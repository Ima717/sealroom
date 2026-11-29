// On-device model status for the header chip and the "prepare" button.
import { reviewModel } from './models';

export type DeviceStatus =
  | { state: 'checking' }
  | { state: 'unsupported'; detail: string }
  | { state: 'downloadable' }
  | { state: 'downloading'; progress: number }
  | { state: 'ready' };

interface LanguageModelStatic {
  availability(opts?: {
    expectedInputs?: { type: string; languages?: string[] }[];
    expectedOutputs?: { type: string; languages?: string[] }[];
  }): Promise<string>;
}

declare global {
  // Chrome built-in AI (Prompt API) global; absent in other browsers.
  // eslint-disable-next-line no-var
  var LanguageModel: LanguageModelStatic | undefined;
}

export async function checkDevice(): Promise<DeviceStatus> {
  if (typeof globalThis.LanguageModel === 'undefined') {
    return { state: 'unsupported', detail: 'This browser has no built-in AI (needs desktop Chrome with on-device AI enabled).' };
  }
  try {
    const a = await globalThis.LanguageModel.availability({
      expectedInputs: [{ type: 'text', languages: ['en'] }],
      expectedOutputs: [{ type: 'text', languages: ['en'] }],
    });
    if (a === 'available') return { state: 'ready' };
    if (a === 'downloading') return { state: 'downloading', progress: 0 };
    if (a === 'downloadable') return { state: 'downloadable' };
    return { state: 'unsupported', detail: 'Chrome reports the on-device model is unavailable on this machine, usually because of hardware, free disk space or a policy.' };
  } catch (e) {
    return { state: 'unsupported', detail: String(e) };
  }
}

/** Must be called from a click (Chrome's user-activation rule). */
export async function prepareDevice(onProgress: (p: number) => void): Promise<void> {
  await reviewModel.initializeDeviceModel((p) => onProgress(p));
}
