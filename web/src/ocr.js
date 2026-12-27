// Offline OCR with Tesseract: engine, worker and language data are all inside the app.
import { createScheduler, createWorker, OEM } from 'tesseract.js';
import workerCode from 'tesseract.js/dist/worker.min.js';
import coreCode from 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js';
import por from '@tesseract.js-data/por/4.0.0_best_int/por.traineddata.gz';
import eng from '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz';
import spa from '@tesseract.js-data/spa/4.0.0_best_int/spa.traineddata.gz';
import fra from '@tesseract.js-data/fra/4.0.0_best_int/fra.traineddata.gz';
import ita from '@tesseract.js-data/ita/4.0.0_best_int/ita.traineddata.gz';
import deu from '@tesseract.js-data/deu/4.0.0_best_int/deu.traineddata.gz';

const LANGUAGES = {
  'pt-BR': ['por', por],
  en: ['eng', eng],
  es: ['spa', spa],
  fr: ['fra', fra],
  it: ['ita', ita],
  de: ['deu', deu],
};

const scriptUrl = (code) => URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
const withTimeout = (promise, ms) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('o OCR não iniciou')), ms))]);

export async function startOcr(language) {
  const [code, data] = LANGUAGES[language] || LANGUAGES['pt-BR'];
  // A page opened from disk cannot make its worker load a second script, so the
  // engine goes in front of the worker code and the library finds it already there.
  const workerPath = scriptUrl(`${coreCode}\n;${workerCode}`);
  const size = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1));
  const scheduler = createScheduler();
  const stop = async () => {
    await scheduler.terminate();
    URL.revokeObjectURL(workerPath);
  };
  try {
    for (let n = 0; n < size; n++) {
      const worker = await withTimeout(
        createWorker([{ code, data: data.slice() }], OEM.LSTM_ONLY, {
          workerPath,
          workerBlobURL: false,
          cacheMethod: 'none',
        }),
        60000,
      );
      scheduler.addWorker(worker);
    }
  } catch (error) {
    await stop();
    throw error;
  }
  return {
    size,
    async recognize(canvas) {
      const { data: result } = await scheduler.addJob('recognize', canvas, {}, { blocks: true, text: false });
      return (result.blocks || []).flatMap((block) => block.paragraphs.flatMap((paragraph) => paragraph.lines));
    },
    stop,
  };
}
