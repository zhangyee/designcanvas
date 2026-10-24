// Test-only bootstrap: the production App's explicit adapter seam, never global detection.
import { createRoot } from 'react-dom/client';
import { App } from '../src/App.js';
import type { AnnotationSurface } from '../src/annotations/surface.js';
const observed = window as unknown as { annotationSurface?: AnnotationSurface; annotationSurfaces: AnnotationSurface[]; registrations: number; maximum: number };
observed.annotationSurfaces = []; observed.registrations = 0; observed.maximum = 0;
createRoot(document.getElementById('root')!).render(<App annotationAdapter={{ registerSurface(surface) {
  observed.annotationSurface = surface; observed.annotationSurfaces.push(surface); observed.maximum = Math.max(observed.maximum, ++observed.registrations);
  return () => { observed.registrations--; observed.annotationSurfaces = observed.annotationSurfaces.filter(item => item !== surface); delete observed.annotationSurface; };
} }} />);
