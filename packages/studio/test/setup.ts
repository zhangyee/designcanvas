// jsdom has no iframe layout engine. Running Grapes' frame onload renderer stalls its
// size observers; retain real editor/model/CSS APIs while isolating that browser boundary.
if (typeof HTMLIFrameElement !== 'undefined') Object.defineProperty(HTMLIFrameElement.prototype, 'onload', { configurable: true, get: () => null, set: () => {} });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
