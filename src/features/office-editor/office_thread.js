// SPDX-License-Identifier: MIT
'use strict';

let zetajs;
let css;
let desktop;
let documentModel;

function startOffice() {
  const context = zetajs.getUnoComponentContext();
  desktop = css.frame.Desktop.create(context);
  zetajs.mainPort.onmessage = function (event) {
    if (event.data.cmd === 'open') {
      openFile(event.data.filename);
      return;
    }
    if (event.data.cmd === 'save') {
      try {
        if (!documentModel) throw new Error('no-document');
        documentModel.store();
        zetajs.mainPort.postMessage({ cmd: 'saved' });
      } catch {
        zetajs.mainPort.postMessage({ cmd: 'save-failed' });
      }
      return;
    }
    if (event.data.cmd === 'convert-pdf') {
      convertPdf(event.data.filename, event.data.output);
      return;
    }
    if (event.data.cmd === 'convert-xls') {
      convertSpreadsheet(event.data.filename, event.data.output);
    }
  };
  zetajs.mainPort.postMessage({ cmd: 'ready' });
}

function convertSpreadsheet(filename, output) {
  let sourceModel;
  try {
    const sourceUrl = conversionFileUrl(filename);
    const outputUrl = conversionFileUrl(output);
    const openProperties = [
      new css.beans.PropertyValue({ Name: 'MacroExecutionMode', Value: 0 }),
      new css.beans.PropertyValue({ Name: 'UpdateDocMode', Value: 0 }),
      new css.beans.PropertyValue({ Name: 'Hidden', Value: true }),
    ];
    sourceModel = desktop.loadComponentFromURL(sourceUrl, '_blank', 0, openProperties);
    if (!sourceModel) throw new Error('convert-open-failed');
    const saveProperties = [
      new css.beans.PropertyValue({ Name: 'FilterName', Value: 'Calc MS Excel 2007 XML' }),
      new css.beans.PropertyValue({ Name: 'Overwrite', Value: true }),
    ];
    sourceModel.storeAsURL(outputUrl, saveProperties);
    zetajs.mainPort.postMessage({ cmd: 'converted' });
  } catch {
    zetajs.mainPort.postMessage({ cmd: 'convert-failed' });
  } finally {
    try { sourceModel?.dispose(); } catch { /* 변환 문서는 다음 작업 전에 정리합니다. */ }
  }
}

function convertPdf(filename, output) {
  let sourceModel;
  try {
    const extension = filename.split('.').pop();
    const filters = {
      doc: 'writer_pdf_Export',
      docx: 'writer_pdf_Export',
      odt: 'writer_pdf_Export',
      xls: 'calc_pdf_Export',
      xlsx: 'calc_pdf_Export',
      ods: 'calc_pdf_Export',
      ppt: 'impress_pdf_Export',
      pptx: 'impress_pdf_Export',
      odp: 'impress_pdf_Export',
    };
    if (!Object.hasOwn(filters, extension)) throw new Error('unsupported-office-format');
    sourceModel = desktop.loadComponentFromURL(conversionFileUrl(filename), '_blank', 0, [
      new css.beans.PropertyValue({ Name: 'MacroExecutionMode', Value: 0 }),
      new css.beans.PropertyValue({ Name: 'UpdateDocMode', Value: 0 }),
      new css.beans.PropertyValue({ Name: 'Hidden', Value: true }),
      new css.beans.PropertyValue({ Name: 'ReadOnly', Value: true }),
    ]);
    if (!sourceModel) throw new Error('convert-open-failed');
    sourceModel.storeToURL(conversionFileUrl(output), [
      new css.beans.PropertyValue({ Name: 'FilterName', Value: filters[extension] }),
      new css.beans.PropertyValue({ Name: 'Overwrite', Value: true }),
    ]);
    zetajs.mainPort.postMessage({ cmd: 'converted' });
  } catch {
    zetajs.mainPort.postMessage({ cmd: 'convert-failed' });
  } finally {
    try { sourceModel?.dispose(); } catch { /* Release the hidden source document. */ }
  }
}

function conversionFileUrl(filename) {
  if (!/^[A-Za-z0-9._-]+$/.test(filename)) throw new Error('unsafe-conversion-filename');
  return `file:///tmp/office/${filename}`;
}

function openFile(filename) {
  try {
    try { documentModel?.dispose(); } catch { /* 이전 문서는 새 문서를 열기 전에 정리합니다. */ }
    const properties = [
      new css.beans.PropertyValue({ Name: 'MacroExecutionMode', Value: 0 }),
      new css.beans.PropertyValue({ Name: 'UpdateDocMode', Value: 0 }),
    ];
    documentModel = desktop.loadComponentFromURL(`file:///tmp/office/${filename}`, '_default', 0, properties);
    if (!documentModel) throw new Error('open-failed');
    const controller = documentModel.getCurrentController();
    controller.getFrame().getContainerWindow().FullScreen = true;
    zetajs.mainPort.postMessage({ cmd: 'opened' });
  } catch {
    zetajs.mainPort.postMessage({ cmd: 'open-failed' });
  }
}

Module.zetajs.then(function (loadedZetajs) {
  zetajs = loadedZetajs;
  css = zetajs.uno.com.sun.star;
  startOffice();
});
