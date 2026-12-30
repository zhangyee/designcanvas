interface Point { x: number; y: number }
interface Stroke {
  target: Element;
  start: Point;
  end: Point;
  duration: number;
  frames: Keyframe[];
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));
const ease = (t: number) => t * t * (3 - 2 * t);

function strokesFor(roots: Element[]) {
  const strokes: Stroke[] = [];
  let budget = 72 - roots.length;
  function visit(target: Element, depth: number, mark = false) {
    const rect = target.getBoundingClientRect();
    const style = getComputedStyle(target);
    const svg = target.localName === 'svg';
    const children = target.childElementCount;
    const split = children && children <= budget && depth < 4 && !mark;
    if (split && svg && children >= 5 && Array.from(target.children).every(e => e.localName === 'g')) {
      budget -= children;
      for (const child of target.children) visit(child, depth + 1, true);
      return;
    }
    const group = split && !svg && !Array.from(target.childNodes).some(n => n.nodeType === 3 && n.textContent?.trim());
    const shell = style.backgroundColor !== 'rgba(0, 0, 0, 0)' || style.backgroundImage !== 'none'
      || style.boxShadow !== 'none' || [style.borderTopWidth, style.borderLeftWidth, style.borderBottomWidth, style.borderRightWidth].some(v => parseFloat(v) > 0);
    if (rect.width && rect.height && (!group || shell)) {
      const { left, top, width, height } = rect;
      const center = { x: left + width / 2, y: top + height / 2 };
      const dab = mark || width < 40 || style.clipPath !== 'none' || (!svg && style.display === 'inline');
      const expand = group && shell;
      let x1 = left, x2 = rect.right;
      if (!dab && !shell && !children && target.textContent?.trim() && style.transform === 'none') {
        const range = target.ownerDocument.createRange();
        range.selectNodeContents(target);
        const text = range.getBoundingClientRect();
        if (text.width && text.left >= left && text.right <= rect.right) {
          x1 = text.left;
          x2 = text.right;
        }
      }
      const start = dab ? center : { x: x1, y: expand ? top : center.y };
      const end = dab ? center : { x: x2, y: expand ? rect.bottom : center.y };
      const inset = (x: number) => 100 * (rect.right - x) / width + '%';
      strokes.push({
        target, start, end,
        duration: mark ? 95 : dab ? 250 : Math.min(2000, 290 + (x2 - x1) * 2.6 + height * 2),
        frames: dab ? [{ opacity: 0 }, { opacity: style.opacity }]
          : [{ clipPath: expand ? 'inset(0 100% 100% 0)' : 'inset(0 ' + inset(x1) + ' 0 0)' },
            { clipPath: 'inset(0 ' + inset(x2) + ' 0 0)' }],
      });
    }
    if (group) {
      budget -= children;
      for (const child of target.children) visit(child, depth + 1);
    }
  }
  if (budget >= 0) for (const root of roots) visit(root, 0);
  return strokes;
}

export interface Reveal {
  hurry: (ms: number) => void;
  cancel: () => void;
}

export function revealBlock(roots: Element[], origin: Point, cadence: number, move: (point: Point) => void,
  seen: (target: Element) => void, done: () => void): Reveal | undefined {
  const strokes = strokesFor(roots);
  if (!strokes.length) return;
  let total = 0, from = origin;
  const timeline = strokes.map(stroke => {
    const { target, start, end, duration, frames } = stroke;
    const distance = Math.hypot(start.x - from.x, start.y - from.y);
    const travel = Math.min(total ? 215 : 85, distance * .85);
    const animation = target.animate(frames, { duration: 1000, fill: 'both' });
    animation.pause();
    animation.currentTime = 0;
    const item = { ...stroke, from, travel, animation, at: total };
    total += travel + duration;
    from = end;
    return item;
  });
  const duration = Math.min(5600, Math.max(900, cadence * .86), 900 + total * 1.25);
  let index = 0, elapsed = 0, last = performance.now(), speed = total / duration;
  let raf = 0, acknowledged = -1;
  function cancel() {
    cancelAnimationFrame(raf);
    for (const item of timeline) item.animation.cancel();
  }
  function tick(now: number) {
    elapsed += Math.max(0, now - last) * speed;
    last = now;
    while (index < timeline.length) {
      const item = timeline[index]!;
      const local = elapsed - item.at;
      const t = clamp((local - item.travel) / item.duration);
      if (t === 1) item.animation.cancel();
      else if (t > 0) item.animation.currentTime = 1000 * t;
      if (t > 0 && acknowledged !== index) {
        acknowledged = index;
        seen(item.target);
      }
      if (t === 1) { index++; continue; }
      const traveling = local < item.travel;
      const a = traveling ? item.from : item.start, b = traveling ? item.start : item.end;
      const progress = traveling ? ease(clamp(local / item.travel)) : t;
      move({ x: a.x + (b.x - a.x) * progress, y: a.y + (b.y - a.y) * progress });
      raf = requestAnimationFrame(tick);
      return;
    }
    done();
  }
  raf = requestAnimationFrame(tick);
  return { cancel, hurry: ms => { speed = Math.max(speed, (total - elapsed) / ms); } };
}
