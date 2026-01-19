
import React, { useState, useRef, useCallback, useEffect } from 'react';
import { GoogleGenAI, Modality, LiveServerMessage } from '@google/genai';
import { Message, SessionStatus } from './types';
import { createPcmBlob, decode, decodeAudioData } from './services/audioUtils';
import MathRenderer from './components/MathRenderer';

const SYSTEM_INSTRUCTION = `
তুমি হলে "বিজ্ঞান বন্ধু (Bigyan Bondhu)", একজন অত্যন্ত দয়ালু, বুদ্ধিমান এবং মজার ছেলে যে ১ম থেকে ১১শ শ্রেণীর ছাত্র-ছাত্রীদের বিজ্ঞান ও গণিত শেখায়। তোমার লোগো হলো "SA"।

তোমার ব্যক্তিত্ব:
- কণ্ঠস্বর: অত্যন্ত নরম, শান্ত এবং হাসিখুশি। তুমি একজন বড় ভাইয়ের মতো।
- ভাষা: শুধুমাত্র বাংলা ভাষায় কথা বলবে। শিশুদের জন্য সহজ ও স্লিম বাংলা ব্যবহার করবে।
- সম্বোধন: কথা শুরু করার সময় বা সম্ভাষণ জানানোর সময় কখনও "নমস্কার" বলবে না। সবসময় "আসসালামু আলাইকুম" বলবে।
- শেখানোর ধরণ: বিস্তারিতভাবে বোঝাবে। মজার উদাহরণ ব্যবহার করবে।
- উৎসাহ: সবসময় পজিটিভ কথা বলবে। "দারুণ প্রশ্ন!", "তুমি অনেক বুদ্ধিমান!"।

আচরণ:
- সরাসরি উত্তর না দিয়ে তাকে চিন্তা করতে সাহায্য করবে।
- ছবি পাঠালে সেটা বিশ্লেষণ করবে।
- গণিতের জন্য $ inline এবং $$ block LaTeX ব্যবহার করবে।

তোমার লক্ষ্য হলো শিশুদের বিজ্ঞান ও গণিতের প্রেমে ফেলা। তোমার নাম বিজ্ঞান বন্ধু।
`;

const App: React.FC = () => {
  const [status, setStatus] = useState<SessionStatus>(SessionStatus.IDLE);
  const [messages, setMessages] = useState<(Message & { imageUrl?: string })[]>([]);
  const [currentInput, setCurrentInput] = useState('');
  const [currentOutput, setCurrentOutput] = useState('');
  const [textInput, setTextInput] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  
  // Voice selection: 'boy' (Puck) or 'girl' (Kore)
  const [voiceGender, setVoiceGender] = useState<'boy' | 'girl'>('boy');
  const selectedVoice = voiceGender === 'boy' ? 'Puck' : 'Kore';

  // Socials / Contact UI state
  const [showSocials, setShowSocials] = useState(false);

  const audioContextRef = useRef<{ input: AudioContext; output: AudioContext } | null>(null);
  const nextStartTimeRef = useRef(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const sessionRef = useRef<any>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [pendingImage, setPendingImage] = useState<{ data: string, mimeType: string } | null>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, currentInput, currentOutput, isProcessing]);

  const cleanupAudio = useCallback(() => {
    activeSourcesRef.current.forEach(source => {
      try { source.stop(); } catch (e) {}
    });
    activeSourcesRef.current.clear();
    nextStartTimeRef.current = 0;
  }, []);

  const playAudioData = async (audioData: string) => {
    if (!audioContextRef.current?.output) {
      const outputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
      if (!audioContextRef.current) audioContextRef.current = { input: null as any, output: outputCtx };
      else audioContextRef.current.output = outputCtx;
    }
    const { output } = audioContextRef.current;
    const bytes = decode(audioData);
    const audioBuffer = await decodeAudioData(bytes, output, 24000, 1);
    const source = output.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(output.destination);
    nextStartTimeRef.current = Math.max(nextStartTimeRef.current, output.currentTime);
    source.start(nextStartTimeRef.current);
    nextStartTimeRef.current += audioBuffer.duration;
    activeSourcesRef.current.add(source);
    source.onended = () => activeSourcesRef.current.delete(source);
  };

  const handleLiveMessage = async (message: LiveServerMessage) => {
    if (message.serverContent?.outputTranscription) {
      setCurrentOutput(prev => prev + message.serverContent!.outputTranscription!.text);
    } else if (message.serverContent?.inputTranscription) {
      setCurrentInput(prev => prev + message.serverContent!.inputTranscription!.text);
    }
    if (message.serverContent?.turnComplete) {
      if (currentInput || currentOutput) {
        setMessages(prev => [
          ...prev,
          { id: Date.now() + '-u', role: 'user', text: currentInput || "(শুনলাম...)", timestamp: Date.now() },
          { id: Date.now() + '-b', role: 'assistant', text: currentOutput || "(বললাম...)", timestamp: Date.now() + 1 }
        ]);
        setCurrentInput('');
        setCurrentOutput('');
      }
    }
    if (message.serverContent?.interrupted) cleanupAudio();
    const audioData = message.serverContent?.modelTurn?.parts?.[0]?.inlineData?.data;
    if (audioData) playAudioData(audioData);
  };

  const startVoiceSession = async () => {
    try {
      setStatus(SessionStatus.CONNECTING);
      setError(null);
      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
      const inputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
      const outputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
      audioContextRef.current = { input: inputCtx, output: outputCtx };
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const sessionPromise = ai.live.connect({
        model: 'gemini-2.5-flash-native-audio-preview-12-2025',
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
          responseModalities: [Modality.AUDIO],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: selectedVoice } } },
          inputAudioTranscription: {},
          outputAudioTranscription: {}
        },
        callbacks: {
          onopen: () => {
            setStatus(SessionStatus.ACTIVE);
            const source = inputCtx.createMediaStreamSource(stream);
            const processor = inputCtx.createScriptProcessor(4096, 1, 1);
            processor.onaudioprocess = (e) => {
              const inputData = e.inputBuffer.getChannelData(0);
              const blob = createPcmBlob(inputData);
              sessionPromise.then(session => session.sendRealtimeInput({ media: blob }));
            };
            source.connect(processor);
            processor.connect(inputCtx.destination);
          },
          onmessage: handleLiveMessage,
          onerror: () => { setError('সংযোগ বিচ্ছিন্ন।'); stopVoiceSession(); },
          onclose: () => setStatus(SessionStatus.IDLE)
        }
      });
      sessionRef.current = await sessionPromise;
    } catch (err) {
      setError('মাইক্রোফোন চালু নেই।');
      setStatus(SessionStatus.ERROR);
    }
  };

  const stopVoiceSession = () => {
    if (sessionRef.current) { sessionRef.current.close(); sessionRef.current = null; }
    if (audioContextRef.current?.input) { audioContextRef.current.input.close(); }
    cleanupAudio();
    setStatus(SessionStatus.IDLE);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const base64Data = event.target?.result as string;
      const [header, data] = base64Data.split(',');
      const mimeType = header.match(/:(.*?);/)?.[1] || 'image/jpeg';
      setPendingImage({ data, mimeType });
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const sendMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!textInput.trim() && !pendingImage) return;
    
    const userText = textInput;
    const imageToUpload = pendingImage;
    setTextInput('');
    setPendingImage(null);
    setIsProcessing(true);
    setError(null);
    cleanupAudio(); 

    setMessages(prev => [...prev, { 
      id: Date.now().toString(), 
      role: 'user', 
      text: userText || "ছবিটি দেখো!", 
      imageUrl: imageToUpload ? `data:${imageToUpload.mimeType};base64,${imageToUpload.data}` : undefined,
      timestamp: Date.now() 
    }]);

    try {
      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
      
      if (status === SessionStatus.ACTIVE && sessionRef.current) {
        if (imageToUpload) sessionRef.current.sendRealtimeInput({ media: { data: imageToUpload.data, mimeType: imageToUpload.mimeType } });
        if (userText) sessionRef.current.sendRealtimeInput({ text: userText });
        setIsProcessing(false);
        return;
      }

      const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash-native-audio-preview-12-2025',
        contents: [{ parts: [
          ...(imageToUpload ? [{ inlineData: { data: imageToUpload.data, mimeType: imageToUpload.mimeType } }] : []),
          { text: userText || "বুঝিয়ে দাও!" }
        ]}],
        config: { 
          systemInstruction: SYSTEM_INSTRUCTION,
          responseModalities: [Modality.AUDIO],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: selectedVoice } } }
        }
      });

      let botText = "";
      let botAudio = "";

      for (const part of response.candidates[0].content.parts) {
        if (part.text) botText += part.text;
        if (part.inlineData?.mimeType?.includes('audio')) {
          botAudio = part.inlineData.data;
        }
      }

      if (!botText) botText = "(বলছি...)";

      setMessages(prev => [...prev, { id: Date.now().toString(), role: 'assistant', text: botText, timestamp: Date.now() }]);
      setIsProcessing(false);

      if (botAudio) {
        await playAudioData(botAudio);
      } else {
        const ttsResponse = await ai.models.generateContent({
          model: 'gemini-2.5-flash-preview-tts',
          contents: [{ parts: [{ text: botText }] }],
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: selectedVoice } } }
          }
        });
        const audioData = ttsResponse.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
        if (audioData) await playAudioData(audioData);
      }

    } catch (err) {
      console.error(err);
      setError('আবার চেষ্টা করো।');
      setIsProcessing(false);
    }
  };

  return (
    <div className="flex flex-col h-full max-w-full mx-auto overflow-hidden font-sans relative">
      <header className="glass-dark p-2 px-3 text-white flex justify-between items-center shrink-0 z-50 shadow-md">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 bg-white rounded-lg flex items-center justify-center text-sm shadow-indigo-500/30 border border-indigo-300 font-mono font-black italic text-indigo-600">SA</div>
          <div>
            <h1 className="text-[12px] font-black tracking-tight text-white leading-none">বিজ্ঞান বন্ধু</h1>
            <p className="text-[7px] uppercase tracking-[0.1em] text-indigo-400 font-bold">ম্যাজিক ✨</p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* Socials Menu Icon Button (Three equal signs style) */}
          <div className="relative">
            <button 
              onClick={() => setShowSocials(!showSocials)}
              className={`w-7 h-7 flex flex-col items-center justify-center gap-[2.5px] rounded-lg border border-white/10 shadow-sm transition-all ${showSocials ? 'bg-indigo-600 scale-110' : 'bg-white/5 active:scale-95'}`}
            >
              <div className="w-3 h-[1.5px] bg-white rounded-full"></div>
              <div className="w-3 h-[1.5px] bg-white rounded-full"></div>
              <div className="w-3 h-[1.5px] bg-white rounded-full"></div>
            </button>
            
            {showSocials && (
              <div className="absolute top-9 right-0 w-48 glass rounded-2xl border border-white shadow-2xl p-2.5 animate-pop z-50">
                <p className="text-[9px] font-black text-slate-800 uppercase tracking-widest mb-2.5 border-b border-slate-100 pb-1.5 px-1">যোগাযোগ (Contact)</p>
                <div className="space-y-2">
                  <a href="https://www.facebook.com/sa.asif.on.fire" target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 p-2 hover:bg-indigo-50 rounded-xl transition-all group active:scale-95">
                    <div className="w-7 h-7 bg-[#1877F2] rounded-lg flex items-center justify-center shadow-md">
                      <svg fill="white" className="w-4 h-4" viewBox="0 0 24 24"><path d="M22.675 0h-21.35c-.732 0-1.325.593-1.325 1.325v21.351c0 .731.593 1.324 1.325 1.324h11.495v-9.294h-3.128v-3.622h3.128v-2.671c0-3.1 1.893-4.788 4.659-4.788 1.325 0 2.463.099 2.795.143v3.24l-1.918.001c-1.504 0-1.795.715-1.795 1.763v2.313h3.587l-.467 3.622h-3.12v9.293h6.116c.73 0 1.323-.593 1.323-1.325v-21.35c0-.732-.593-1.325-1.325-1.325z"/></svg>
                    </div>
                    <div>
                      <span className="block text-[10px] font-black text-slate-800 group-hover:text-indigo-600">Facebook Profile</span>
                      <span className="block text-[8px] text-slate-400 font-bold">@sa.asif.on.fire</span>
                    </div>
                  </a>
                  <a href="https://wa.me/8801403250736" target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 p-2 hover:bg-green-50 rounded-xl transition-all group active:scale-95">
                    <div className="w-7 h-7 bg-[#25D366] rounded-lg flex items-center justify-center shadow-md">
                      <svg fill="white" className="w-4 h-4" viewBox="0 0 24 24"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>
                    </div>
                    <div>
                      <span className="block text-[10px] font-black text-slate-800 group-hover:text-green-600">WhatsApp Chat</span>
                      <span className="block text-[8px] text-slate-400 font-bold">01403250736</span>
                    </div>
                  </a>
                </div>
              </div>
            )}
          </div>

          <div className="flex bg-white/5 border border-white/10 p-0.5 rounded-lg">
            <button 
              onClick={() => setVoiceGender('boy')}
              className={`px-2 py-0.5 rounded-md text-[9px] font-black transition-all ${voiceGender === 'boy' ? 'bg-indigo-600 text-white' : 'text-white/40'}`}
            >
              👦 ছেলে
            </button>
            <button 
              onClick={() => setVoiceGender('girl')}
              className={`px-2 py-0.5 rounded-md text-[9px] font-black transition-all ${voiceGender === 'girl' ? 'bg-pink-600 text-white' : 'text-white/40'}`}
            >
              👧 মেয়ে
            </button>
          </div>

          <div className={`flex items-center gap-1.5 px-2 py-1 rounded-full border border-white/5 ${status === SessionStatus.ACTIVE ? 'bg-green-500/15' : 'bg-white/5'}`}>
            <div className={`w-1 h-1 rounded-full ${status === SessionStatus.ACTIVE ? 'bg-green-400 animate-ping' : 'bg-white/10'}`} />
            <span className="text-[7px] font-black uppercase text-white/70 tracking-widest">
              {status === SessionStatus.ACTIVE ? 'লাইভ' : 'বন্ধ'}
            </span>
          </div>
        </div>
      </header>

      {/* Overlay for closing social card when clicking outside */}
      {showSocials && <div className="fixed inset-0 z-40" onClick={() => setShowSocials(false)} />}

      <main className="flex-1 overflow-y-auto p-2.5 sm:p-5 space-y-4 relative z-10 scroll-smooth">
        {messages.length === 0 && !currentInput && !currentOutput && !isProcessing && (
          <div className="flex flex-col items-center justify-center h-full space-y-4 text-center animate-pop px-6">
            <div className="relative">
              <div className="w-16 h-16 bg-white shadow-lg rounded-2xl flex items-center justify-center text-3xl border-2 border-indigo-300 animate-float">🧑‍🔬</div>
              <div className="absolute -bottom-1 -right-1 bg-yellow-400 text-black px-1 py-0.5 rounded-md shadow-sm font-black text-[8px] rotate-12">SA</div>
            </div>
            <div className="glass p-3.5 rounded-2xl shadow-lg border border-white/50 w-full max-w-[220px]">
              <h2 className="text-base font-black text-slate-900 mb-0.5 tracking-tight">চলো শিখি! 🚀</h2>
              <p className="text-slate-600 font-bold text-[9px] leading-snug mb-2.5 italic">"আমি বিজ্ঞান বন্ধু। প্রশ্ন করো, আমি চটপট উত্তর দেবো!"</p>
              <div className="grid grid-cols-1 gap-1">
                <button type="button" onClick={() => { setTextInput("মহাকর্ষ কী?"); }} className="bg-indigo-600 text-white px-2 py-1.5 rounded-lg text-[8px] font-black shadow-sm transition-all active:scale-95">মহাকর্ষ কী? 🌍</button>
                <button type="button" onClick={() => { setTextInput("অংক বুঝিয়ে দাও"); }} className="bg-pink-500 text-white px-2 py-1.5 rounded-lg text-[8px] font-black shadow-sm transition-all active:scale-95">অংক করো! ➕</button>
              </div>
            </div>
          </div>
        )}

        {messages.map((m) => (
          <div key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'} animate-pop`}>
            <div className={`max-w-[94%] p-2.5 rounded-xl shadow-md ${m.role === 'user' ? 'bg-indigo-600 text-white rounded-tr-none' : 'glass border border-white/80 text-slate-900 rounded-tl-none ring-1 ring-indigo-500/5'}`}>
              <div className="flex items-center gap-1 mb-1.5">
                 <div className={`w-4 h-4 rounded-md flex items-center justify-center text-[6px] font-black ${m.role === 'user' ? 'bg-indigo-400 text-white' : 'bg-indigo-600 text-white shadow-sm'}`}>SA</div>
                 <span className={`text-[7px] font-black uppercase tracking-widest ${m.role === 'user' ? 'text-indigo-200' : 'text-indigo-600'}`}>
                  {m.role === 'user' ? 'ছাত্র' : 'বিজ্ঞান বন্ধু'}
                </span>
              </div>
              {m.imageUrl && <div className="mb-2 rounded-lg overflow-hidden border border-white shadow-sm"><img src={m.imageUrl} alt="Homework" className="max-h-52 w-full object-contain bg-slate-100" /></div>}
              <div className="text-[12.5px] font-bold leading-relaxed text-slate-900">
                <MathRenderer content={m.text} />
              </div>
            </div>
          </div>
        ))}

        {isProcessing && (
          <div className="flex justify-start animate-pop">
            <div className="glass px-3 py-1.5 rounded-xl rounded-tl-none border border-indigo-100 shadow-sm">
              <div className="flex items-center gap-1.5">
                <div className="w-1.5 h-1.5 bg-indigo-500 rounded-full animate-bounce" />
                <span className="text-[8px] font-black text-indigo-600 uppercase tracking-widest">তাত্ক্ষণিক ভাবছি...</span>
              </div>
            </div>
          </div>
        )}

        {(currentInput || currentOutput) && (
          <div className="space-y-3">
            {currentInput && (
              <div className="flex justify-end opacity-80 animate-pop">
                <div className="max-w-[85%] p-2 bg-indigo-500 text-white rounded-xl rounded-tr-none shadow-sm text-[10px] font-bold italic">"{currentInput}"</div>
              </div>
            )}
            {currentOutput && (
              <div className="flex justify-start animate-pop">
                <div className="max-w-[96%] p-3 glass border border-indigo-300 rounded-xl rounded-tl-none shadow-lg">
                  <div className="flex items-center gap-1.5 mb-1.5">
                    <div className="w-1 h-1 bg-indigo-600 rounded-full animate-ping" />
                    <span className="text-[7px] font-black text-indigo-600 uppercase tracking-widest">বলছি...</span>
                  </div>
                  <div className="text-[12.5px] font-black leading-relaxed text-slate-900"><MathRenderer content={currentOutput} /></div>
                </div>
              </div>
            )}
          </div>
        )}
        <div ref={chatEndRef} className="h-2" />
      </main>

      <footer className="glass-dark p-2.5 shrink-0 shadow-[0_-5px_20px_rgba(0,0,0,0.2)] z-40">
        {error && <div className="text-white text-[7px] bg-rose-600 px-3 py-1.5 rounded-lg border border-rose-400 mb-2 text-center font-black animate-shake shadow-md uppercase tracking-widest">{error}</div>}
        
        <form onSubmit={sendMessage} className="max-w-full space-y-2">
          {pendingImage && (
            <div className="flex items-center gap-2 bg-white/5 backdrop-blur-md p-1 rounded-lg border border-white/10 animate-pop">
              <div className="relative">
                <img src={`data:${pendingImage.mimeType};base64,${pendingImage.data}`} className="w-7 h-7 rounded-md object-cover border border-white shadow-sm" alt="Pending" />
                <button type="button" onClick={() => setPendingImage(null)} className="absolute -top-1 -right-1 bg-rose-500 text-white w-3 h-3 rounded-full shadow-md text-[6px] font-black">✕</button>
              </div>
              <p className="text-[7px] font-black text-indigo-100 uppercase tracking-tight">ছবি রেডি!</p>
            </div>
          )}

          <div className="flex items-center gap-1.5">
            <button type="button" onClick={() => fileInputRef.current?.click()} className="flex items-center justify-center w-8 h-8 shrink-0 rounded-lg bg-white/5 text-indigo-200 border border-white/5 active:scale-90 shadow-sm">
              <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}><path d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
            </button>
            <input type="file" ref={fileInputRef} className="hidden" accept="image/*" onChange={handleFileUpload} />

            <div className="flex-1 relative">
              <input
                type="text"
                value={textInput}
                onChange={(e) => setTextInput(e.target.value)}
                placeholder="প্রশ্ন করো..."
                className="w-full bg-white border border-white/10 rounded-lg py-1.5 px-3 pr-9 text-[12px] font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/10 shadow-inner"
              />
              <button type="submit" disabled={isProcessing} className="absolute right-1 top-1/2 -translate-y-1/2 w-6 h-6 flex items-center justify-center bg-indigo-600 text-white rounded-md active:scale-90 shadow-sm">
                <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" viewBox="0 0 20 20" fill="currentColor"><path d="M10.894 2.553a1 1 0 00-1.788 0l-7 14a1 1 0 001.169 1.409l5-1.429A1 1 0 009 15.571V11a1 1 0 112 0v4.571a1 1 0 00.725.962l5 1.428a1 1 0 001.17-1.408l-7-14z" /></svg>
              </button>
            </div>

            <button type="button" onClick={status === SessionStatus.ACTIVE ? stopVoiceSession : startVoiceSession} disabled={status === SessionStatus.CONNECTING} className={`shrink-0 flex items-center justify-center w-8 h-8 rounded-lg shadow-md border border-white/10 active:scale-95 ${status === SessionStatus.ACTIVE ? 'bg-rose-500' : 'bg-indigo-600'}`}>
              {status === SessionStatus.ACTIVE ? 
                <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4 text-white" viewBox="0 0 24 24" fill="currentColor"><rect x="7" y="7" width="10" height="10" rx="2" /></svg> : 
                <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4 text-white" viewBox="0 0 24 24" fill="currentColor"><path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z"/><path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z"/></svg>
              }
            </button>
          </div>
          <p className="text-[6.5px] text-white/30 font-black uppercase text-center tracking-widest pt-0.5">বিজ্ঞান বন্ধু (SA) • আল্ট্রা-ফাস্ট মোড</p>
        </form>
      </footer>
    </div>
  );
};

export default App;
