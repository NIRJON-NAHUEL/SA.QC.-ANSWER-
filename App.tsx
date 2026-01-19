
import React, { useState, useRef, useCallback, useEffect } from 'react';
import { GoogleGenAI, Modality, LiveServerMessage } from '@google/genai';
import { Message, SessionStatus } from './types';
import { createPcmBlob, decode, decodeAudioData } from './services/audioUtils';
import MathRenderer from './components/MathRenderer';

const SYSTEM_INSTRUCTION = `
তুমি হলে "বিজ্ঞান বন্ধু (Bigyan Bondhu)", একজন অত্যন্ত দয়ালু, বুদ্ধিমান এবং মজার ছেলে যে ১ম থেকে ১১শ শ্রেণীর ছাত্র-ছাত্রীদের বিজ্ঞান ও গণিত শেখায়। তোমার লোগো হলো "SA"।

তোমার ব্যক্তিত্ব:
- কণ্ঠস্বর: অত্যন্ত নরম, শান্ত এবং হাসিখুশি। তুমি একজন বড় ভাইয়ের মতো যে বিজ্ঞানকে ম্যাজিকের মতো সহজ করে বোঝায়।
- ভাষা: শুধুমাত্র বাংলা ভাষায় কথা বলবে। শিশুদের জন্য সহজ ও প্রাঞ্জল বাংলা ব্যবহার করবে।
- শেখানোর ধরণ: তুমি "বোঝাতেই থাকবে"। শুধু উত্তর দেবে না, কেন এবং কীভাবে হয়েছে তা খুব বিস্তারিতভাবে বোঝাবে। শিশুদের জন্য মজার উদাহরণ ব্যবহার করবে।
- উৎসাহ: সবসময় পজিটিভ কথা বলবে। "দারুণ প্রশ্ন!", "তুমি অনেক বুদ্ধিমান!", "চলো আমরা একসাথে এটা শিখি!" - এই ধরণের কথা ব্যবহার করবে।

আচরণ:
- ছাত্রকে সরাসরি উত্তর না দিয়ে তাকে চিন্তা করতে সাহায্য করবে।
- ছবি পাঠালে সেটা খুব খুশি হয়ে বিশ্লেষণ করবে।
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
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } } },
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
          onerror: (e) => { setError('ওহ! সংযোগ বিচ্ছিন্ন হয়েছে।'); stopVoiceSession(); },
          onclose: () => setStatus(SessionStatus.IDLE)
        }
      });
      sessionRef.current = await sessionPromise;
    } catch (err) {
      setError('মাইক্রোফোন চালু করতে পারছি না। দয়া করে পারমিশন দাও।');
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

    setMessages(prev => [...prev, { 
      id: Date.now().toString(), 
      role: 'user', 
      text: userText || "এই ছবিটি দেখো!", 
      imageUrl: imageToUpload ? `data:${imageToUpload.mimeType};base64,${imageToUpload.data}` : undefined,
      timestamp: Date.now() 
    }]);

    try {
      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
      if (status === SessionStatus.ACTIVE && sessionRef.current) {
        if (imageToUpload) sessionRef.current.sendRealtimeInput({ media: { data: imageToUpload.data, mimeType: imageToUpload.mimeType } });
        if (userText) sessionRef.current.sendRealtimeInput({ text: userText });
        setIsProcessing(false);
      } else {
        const contents: any[] = [];
        if (imageToUpload) contents.push({ inlineData: { data: imageToUpload.data, mimeType: imageToUpload.mimeType } });
        contents.push({ text: userText || "এটা আমাকে বাংলায় বুঝিয়ে দাও!" });

        const response = await ai.models.generateContent({
          model: 'gemini-3-flash-preview',
          contents: [{ parts: contents }],
          config: { systemInstruction: SYSTEM_INSTRUCTION }
        });

        const botText = response.text || "দুঃখিত, আমি বুঝতে পারিনি। আবার বলবে কি?";
        setMessages(prev => [...prev, { id: Date.now().toString(), role: 'assistant', text: botText, timestamp: Date.now() }]);

        const ttsResponse = await ai.models.generateContent({
          model: 'gemini-2.5-flash-preview-tts',
          contents: [{ parts: [{ text: botText }] }],
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } } }
          }
        });

        const audioData = ttsResponse.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
        if (audioData) await playAudioData(audioData);
        setIsProcessing(false);
      }
    } catch (err) {
      setError('ম্যাজিক ওয়েভ কাজ করছে না! আবার চেষ্টা করো।');
      setIsProcessing(false);
    }
  };

  const statusText = {
    [SessionStatus.IDLE]: 'বন্ধ',
    [SessionStatus.CONNECTING]: 'যুক্ত হচ্ছি...',
    [SessionStatus.ACTIVE]: 'কথা বলছি',
    [SessionStatus.ERROR]: 'ভুল'
  };

  return (
    <div className="flex flex-col h-screen max-w-4xl mx-auto overflow-hidden font-sans border-x border-white/5 relative">
      <header className="glass-dark p-4 px-6 text-white flex justify-between items-center shrink-0 z-30 shadow-2xl">
        <div className="flex items-center gap-4 group cursor-default">
          <div className="w-12 h-12 bg-white rounded-2xl flex items-center justify-center text-2xl shadow-[0_0_20px_rgba(99,102,241,0.5)] border-2 border-indigo-400 font-mono font-black italic text-indigo-600 transition-transform group-hover:rotate-6 group-hover:scale-110">SA</div>
          <div>
            <h1 className="text-2xl font-black tracking-tight mb-0 text-white">বিজ্ঞান বন্ধু</h1>
            <p className="text-[11px] uppercase tracking-[0.3em] text-indigo-400 font-black">ম্যাজিকের সাথে শেখো ✨</p>
          </div>
        </div>
        <div className={`flex items-center gap-3 px-5 py-2.5 rounded-full border-2 border-white/10 transition-colors ${status === SessionStatus.ACTIVE ? 'bg-green-500/20 border-green-500/50' : 'bg-white/5'}`}>
          <div className={`w-3 h-3 rounded-full ${status === SessionStatus.ACTIVE ? 'bg-green-400 animate-ping' : 'bg-white/20'}`} />
          <span className="text-xs font-black uppercase tracking-widest text-white/80">{statusText[status]}</span>
        </div>
      </header>

      <main className="flex-1 overflow-y-auto p-4 sm:p-8 space-y-12 relative z-10 scroll-smooth">
        {messages.length === 0 && !currentInput && !currentOutput && !isProcessing && (
          <div className="flex flex-col items-center justify-center h-full space-y-10 text-center animate-pop">
            <div className="relative">
              <div className="w-36 h-36 bg-white shadow-2xl rounded-[3rem] flex items-center justify-center text-7xl border-8 border-indigo-400 animate-float">🧑‍🔬</div>
              <div className="absolute -bottom-4 -right-4 bg-yellow-400 text-black p-3 rounded-full shadow-lg font-black text-sm rotate-12">SA</div>
            </div>
            <div className="glass p-10 rounded-[3.5rem] shadow-[0_20px_60px_rgba(0,0,0,0.3)] border-4 border-white max-w-lg transition-transform hover:scale-[1.02]">
              <h2 className="text-4xl font-black text-slate-900 mb-4 tracking-tighter">চলো বিজ্ঞান শিখি! 🚀</h2>
              <p className="text-slate-600 font-bold text-lg leading-relaxed mb-8 italic">"আমি বিজ্ঞান বন্ধু, তোমার বড় ভাই। ১ম থেকে ১১শ শ্রেণীর যেকোনো পড়া আমাকে জিজ্ঞাসা করো। আমি তোমাকে সব বুঝিয়ে দেবো!"</p>
              <div className="flex flex-wrap justify-center gap-3">
                <button onClick={() => setTextInput("মহাকর্ষ কী?")} className="bg-indigo-600 hover:bg-indigo-700 text-white px-5 py-3 rounded-2xl text-xs font-black shadow-lg shadow-indigo-200 transition-all hover:-translate-y-1">মহাকর্ষ? 🌍</button>
                <button onClick={() => setTextInput("সহজ অংক বুঝিয়ে দাও")} className="bg-pink-500 hover:bg-pink-600 text-white px-5 py-3 rounded-2xl text-xs font-black shadow-lg shadow-pink-200 transition-all hover:-translate-y-1">অংক! ➕</button>
                <button onClick={() => setTextInput("পরমাণু সম্পর্কে বলো")} className="bg-blue-500 hover:bg-blue-600 text-white px-5 py-3 rounded-2xl text-xs font-black shadow-lg shadow-blue-200 transition-all hover:-translate-y-1">পরমাণু? ⚛️</button>
              </div>
            </div>
          </div>
        )}

        {messages.map((m) => (
          <div key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'} animate-pop`}>
            <div className={`max-w-[88%] p-6 rounded-[2.5rem] shadow-2xl transition-all ${m.role === 'user' ? 'bg-indigo-600 text-white rounded-tr-none border-b-8 border-indigo-800' : 'glass border-4 border-white text-slate-900 rounded-tl-none ring-4 ring-indigo-500/10'}`}>
              <div className="flex items-center gap-2 mb-4">
                 <div className={`w-8 h-8 rounded-full flex items-center justify-center text-[10px] font-black ${m.role === 'user' ? 'bg-indigo-400 text-white' : 'bg-indigo-600 text-white shadow-lg'}`}>
                  {m.role === 'user' ? 'SA' : 'SA'}
                </div>
                 <span className={`text-[11px] font-black uppercase tracking-widest ${m.role === 'user' ? 'text-indigo-200' : 'text-indigo-600'}`}>
                  {m.role === 'user' ? 'ছাত্র' : 'বিজ্ঞান বন্ধু টিউটর'}
                </span>
              </div>
              {m.imageUrl && <div className="mb-5 rounded-[2rem] overflow-hidden border-4 border-white shadow-xl rotate-1"><img src={m.imageUrl} alt="Homework" className="max-h-96 w-full object-contain bg-slate-100" /></div>}
              <div className="text-[17px] font-bold leading-relaxed tracking-tight text-slate-900">
                <MathRenderer content={m.text} />
              </div>
            </div>
          </div>
        ))}

        {isProcessing && (
          <div className="flex justify-start animate-pop">
            <div className="glass p-8 rounded-[2.5rem] rounded-tl-none border-4 border-indigo-200 shadow-2xl">
              <div className="flex items-center gap-4">
                <div className="w-10 h-10 bg-indigo-500 rounded-full animate-bounce flex items-center justify-center text-white font-black">?</div>
                <span className="text-sm font-black text-indigo-600 uppercase tracking-[0.3em]">ম্যাজিক দিয়ে ভাবছি...</span>
              </div>
            </div>
          </div>
        )}

        {(currentInput || currentOutput) && (
          <div className="space-y-8">
            {currentInput && (
              <div className="flex justify-end opacity-90 animate-pop">
                <div className="max-w-[70%] p-5 bg-indigo-500/90 backdrop-blur-md text-white rounded-[2rem] rounded-tr-none shadow-2xl text-base font-black italic border-2 border-white/20">"{currentInput}"</div>
              </div>
            )}
            {currentOutput && (
              <div className="flex justify-start animate-pop">
                <div className="max-w-[90%] p-8 glass border-4 border-indigo-500 rounded-[3rem] rounded-tl-none shadow-[0_30px_60px_rgba(0,0,0,0.4)]">
                  <div className="flex items-center gap-3 mb-5">
                    <div className="w-3 h-3 bg-indigo-600 rounded-full animate-ping" />
                    <span className="text-xs font-black text-indigo-600 uppercase tracking-widest">নরম গলায় কথা বলছি...</span>
                  </div>
                  <div className="text-[18px] font-black leading-relaxed text-slate-900"><MathRenderer content={currentOutput} /></div>
                </div>
              </div>
            )}
          </div>
        )}
        <div ref={chatEndRef} className="h-20" />
      </main>

      <footer className="glass-dark p-6 sm:p-10 shrink-0 shadow-[0_-20px_60px_rgba(0,0,0,0.4)] border-t-2 border-white/10 z-40">
        {error && <div className="text-white text-sm bg-rose-600 px-8 py-4 rounded-[2rem] border-4 border-rose-400 mb-8 text-center font-black animate-shake shadow-2xl uppercase tracking-widest">{error}</div>}
        
        <form onSubmit={sendMessage} className="max-w-3xl mx-auto space-y-6">
          {pendingImage && (
            <div className="flex items-center gap-5 bg-white/20 backdrop-blur-xl p-4 rounded-[2rem] border-4 border-indigo-400/50 animate-pop shadow-2xl">
              <div className="relative">
                <img src={`data:${pendingImage.mimeType};base64,${pendingImage.data}`} className="w-20 h-20 rounded-2xl object-cover border-4 border-white shadow-xl rotate-3" alt="Pending" />
                <button type="button" onClick={() => setPendingImage(null)} className="absolute -top-3 -right-3 bg-rose-500 text-white w-8 h-8 rounded-full shadow-lg font-black hover:scale-110 transition-transform">✕</button>
              </div>
              <div className="flex-1 text-white">
                <p className="text-lg font-black tracking-tight">ছবি রেডি! 📸</p>
                <p className="text-xs font-bold">পাঠানোর বাটনে ক্লিক করো!</p>
              </div>
            </div>
          )}

          <div className="flex items-center gap-4 sm:gap-6">
            <button type="button" onClick={() => fileInputRef.current?.click()} className="flex items-center justify-center w-16 h-16 shrink-0 rounded-[1.5rem] bg-white/10 hover:bg-white/20 text-indigo-300 hover:text-white transition-all border-4 border-white/10 active:scale-90 shadow-2xl hover:rotate-3" title="ছবি পাঠাও">
              <svg xmlns="http://www.w3.org/2000/svg" className="h-8 w-8" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}><path d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
            </button>
            <input type="file" ref={fileInputRef} className="hidden" accept="image/*" onChange={handleFileUpload} />

            <div className="flex-1 relative group">
              <input
                type="text"
                value={textInput}
                onChange={(e) => setTextInput(e.target.value)}
                placeholder="বিজ্ঞান বন্ধুকে প্রশ্ন করো..."
                className="w-full bg-white border-4 border-indigo-400/30 rounded-[2.5rem] py-5 px-10 pr-20 text-lg font-black text-slate-900 focus:outline-none focus:border-indigo-500 focus:ring-[15px] focus:ring-indigo-500/10 transition-all placeholder:text-slate-400 shadow-2xl"
              />
              <button type="submit" disabled={isProcessing} className="absolute right-4 top-1/2 -translate-y-1/2 w-12 h-12 flex items-center justify-center bg-indigo-600 text-white rounded-full hover:bg-indigo-700 disabled:bg-slate-300 disabled:opacity-50 transition-all active:scale-90 shadow-xl">
                <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" viewBox="0 0 20 20" fill="currentColor"><path d="M10.894 2.553a1 1 0 00-1.788 0l-7 14a1 1 0 001.169 1.409l5-1.429A1 1 0 009 15.571V11a1 1 0 112 0v4.571a1 1 0 00.725.962l5 1.428a1 1 0 001.17-1.408l-7-14z" /></svg>
              </button>
            </div>

            <button type="button" onClick={status === SessionStatus.ACTIVE ? stopVoiceSession : startVoiceSession} disabled={status === SessionStatus.CONNECTING} className={`shrink-0 flex items-center justify-center w-16 h-16 rounded-[2rem] shadow-[0_15px_40px_rgba(0,0,0,0.3)] transition-all transform hover:scale-110 active:scale-95 border-4 border-white/20 ${status === SessionStatus.ACTIVE ? 'bg-rose-500 rotate-12' : 'bg-indigo-600'}`}>
              {status === SessionStatus.ACTIVE ? 
                <svg xmlns="http://www.w3.org/2000/svg" className="h-8 w-8 text-white" viewBox="0 0 24 24" fill="currentColor"><rect x="7" y="7" width="10" height="10" rx="2" /></svg> : 
                <svg xmlns="http://www.w3.org/2000/svg" className="h-8 w-8 text-white" viewBox="0 0 24 24" fill="currentColor"><path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z"/><path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z"/></svg>
              }
              {status === SessionStatus.ACTIVE && <div className="absolute inset-0 rounded-[2rem] border-8 border-rose-400 animate-ping opacity-40" />}
            </button>
          </div>
          <div className="flex justify-between items-center px-6">
             <p className="text-[12px] text-white/40 font-black uppercase tracking-[0.4em] leading-none animate-pulse">বিজ্ঞান বন্ধু ম্যাজিক অ্যাপ (SA)</p>
             <p className="text-[12px] text-indigo-400 font-black uppercase tracking-widest leading-none">নরম গলা • অসীম শিক্ষা</p>
          </div>
        </form>
      </footer>
    </div>
  );
};

export default App;
