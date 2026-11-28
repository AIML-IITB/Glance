// WebGPU is only usable when the browser hands back an adapter. Android WebViews (and some desktops) expose
// navigator.gpu but return no adapter; picking 'webgpu' on navigator.gpu alone made the voice (Kokoro) and the
// embeddings fail with "no available backend found", and a failed WebGPU attempt also broke the WASM retry.
let usable: Promise<boolean> | null = null;

export function webGpuUsable(): Promise<boolean> {
  usable ??= (async () => {
    try {
      const gpu = (globalThis as unknown as { navigator?: { gpu?: { requestAdapter(): Promise<unknown> } } }).navigator?.gpu;
      return !!gpu && !!(await gpu.requestAdapter());
    } catch {
      return false;
    }
  })();
  return usable;
}
