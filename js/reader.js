// Runs in the background so a 25,000-row file doesn't freeze the page.
importScripts("../vendor/xlsx-0.20.3.min.js");
const ready = import("./workbook.js?v=dev");

self.onmessage = async ({ data: file }) => {
  try {
    const { readWorkbook } = await ready;
    self.postMessage({ book: readWorkbook(XLSX, await file.arrayBuffer(), file.name) });
  } catch (e) {
    self.postMessage({ error: e.message });
  }
};
