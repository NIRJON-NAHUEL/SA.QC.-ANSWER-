
import React, { useEffect, useRef } from 'react';

interface MathRendererProps {
  content: string;
}

const MathRenderer: React.FC<MathRendererProps> = ({ content }) => {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (containerRef.current && (window as any).renderMathInElement) {
      (window as any).renderMathInElement(containerRef.current, {
        delimiters: [
          { left: '$$', right: '$$', display: true },
          { left: '$', right: '$', display: false },
        ],
        throwOnError: false,
      });
    }
  }, [content]);

  const paragraphs = content.split('\n').filter(p => p.trim() !== '');

  return (
    <div ref={containerRef} className="math-content space-y-1.5 leading-snug animate-pop">
      {paragraphs.map((para, idx) => (
        <p key={idx} className="text-black font-bold text-[0.82rem] sm:text-[0.9rem]">
          {para}
        </p>
      ))}
    </div>
  );
};

export default MathRenderer;
