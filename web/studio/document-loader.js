import { t } from '../i18n.js';
export function parseKraLayers(xml, width, height) {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const image = doc.querySelector("IMAGE");
  if (doc.querySelector("parsererror") || !image)
    throw Error(t('documentLoader.invalidKra'));
  if (
    Number(image.getAttribute("width")) !== width ||
    Number(image.getAttribute("height")) !== height
  )
    throw Error(t('documentLoader.sizeMismatch'));
  const result = [];
  function walk(parent, depth = 0, parentVisible = true) {
    for (const layer of parent?.children || []) {
      if (layer.localName !== "layer" && layer.localName !== "mask") continue;
      const visible = layer.getAttribute("visible") !== "0";
      const type = layer.getAttribute("nodetype") || (layer.localName === "mask" ? "transparencymask" : "paintlayer");
      const group = type === "grouplayer";
      result.push({
        uuid: layer.getAttribute("uuid") || null,
        name: layer.getAttribute("name") || t('documentLoader.unnamed'),
        depth,
        visible,
        effectiveVisible: parentVisible && visible,
        type,
        mask: type.endsWith("mask"),
        group,
        opacity: Number(layer.getAttribute("opacity") ?? 255) / 255,
        blend: layer.getAttribute("compositeop") || "normal",
        inheritAlpha: layer.getAttribute("alphainherit") === "1" ||
          (layer.getAttribute("colorspacename") === "RGBA" && layer.getAttribute("channelflags") === "1110"),
        passThrough: group ? layer.getAttribute("passthrough") === "1" : null,
      });
      walk(
        [...layer.children].find((n) => n.localName === "masks"),
        depth + 1,
        parentVisible && visible,
      );
      walk(
        [...layer.children].find((n) => n.localName === "layers"),
        depth + 1,
        parentVisible && visible,
      );
    }
  }
  walk([...image.children].find((n) => n.localName === "layers"));
  return result;
}
export async function openDocument(file, lifetime) {
  if (file.size > 512 * 1024 * 1024)
    throw Error(t('documentLoader.tooLarge'));
  const bytes = await file.arrayBuffer();
  // The decoding deadline uses active time, including across BFCache restores.
  const deadline = AbortSignal.timeout(120_000);
  const signal = lifetime ? AbortSignal.any([lifetime, deadline]) : deadline;
  signal.throwIfAborted();
  const worker = new Worker(new URL("./document-worker.js", import.meta.url));
  const result = await new Promise((resolve, reject) => {
    const finish = (fn, value) => {
      signal.removeEventListener('abort', abort);
      worker.terminate();
      fn(value);
    };
    const abort = () => finish(reject, deadline.aborted
      ? Error(t('documentLoader.timeout')) : signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }) =>
      data.error ? finish(reject, Error(data.error.startsWith('documentWorker.') ? t(data.error) : data.error)) : finish(resolve, data);
    worker.onerror = (e) => finish(reject, Error(e.message || t('documentLoader.failed')));
    worker.postMessage({ bytes, name: file.name }, [bytes]);
  });
  return {
    ...result,
    name: file.name,
    file,
    layers: result.xml
      ? parseKraLayers(result.xml, result.width, result.height)
      : result.layers.map(layer => ({ ...layer, name: layer.name || t('documentLoader.unnamed') })),
  };
}
