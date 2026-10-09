import { useEffect, useRef, useState } from 'react';
export function VirtualArtboard({ name, url, activate, width = 800, height = 600 }: { name: string; url: string; activate: () => void; width?: number | undefined; height?: number | undefined }) {
  const host = useRef<HTMLDivElement>(null); const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!host.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => { setVisible(entries.some(entry => entry.isIntersecting)); }, { rootMargin: '300px' });
    observer.observe(host.current); return () => observer.disconnect();
  }, []);
  return <div ref={host} className="virtual-artboard" style={{ width, height }} onDoubleClick={activate}>
    {visible && <iframe title={`Preview: ${name}`} src={url} sandbox="allow-same-origin" tabIndex={-1} />}
    <button onClick={activate}>Edit {name}</button>
  </div>;
}
