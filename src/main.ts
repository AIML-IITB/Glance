// Placeholder entry; agent C replaces this with the real app wiring (src/ui/*).
import { initFirebase, nanoStatus } from './firebase';

const out = document.getElementById('status')!;
out.textContent = 'Starting Firebase…';
initFirebase()
  .then(async (fb) => { out.textContent = `Firebase ready. Scene model: ${fb.settings.sceneModel}. Nano: ${await nanoStatus()}`; })
  .catch((e) => { out.textContent = `Firebase failed: ${e.message}`; });
