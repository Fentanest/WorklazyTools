import test from 'node:test';
import assert from 'node:assert/strict';
import { extractClipboardImage, resolvePasteTarget } from '../../src/features/image-compare/clipboard.ts';

function dataTransferWithItems(items: Array<{ kind: string; type: string; getAsFile: () => File | null }>): DataTransfer {
  return { items, files: [] } as unknown as DataTransfer;
}
function dataTransferWithFiles(files: File[]): DataTransfer {
  return { items: [], files } as unknown as DataTransfer;
}
function item(file: File) {
  return { kind: 'file', type: file.type, getAsFile: () => file };
}

test('resolvePasteTarget fills the empty side first and otherwise follows the active target', () => {
  assert.equal(resolvePasteTarget({ hasLeft: false, hasRight: false, activeTarget: 'right' }), 'left');
  assert.equal(resolvePasteTarget({ hasLeft: true, hasRight: false, activeTarget: 'left' }), 'right');
  assert.equal(resolvePasteTarget({ hasLeft: true, hasRight: true, activeTarget: 'left' }), 'left');
  assert.equal(resolvePasteTarget({ hasLeft: true, hasRight: true, activeTarget: 'right' }), 'right');
});

test('extractClipboardImage returns a named image File from items or files and ignores text-only clipboard', async () => {
  for (const mime of ['image/png', 'image/jpeg', 'image/webp']) {
    const source = new File([new Uint8Array([1, 2, 3])], 'clipboard.bin', { type: mime });
    const file = extractClipboardImage(dataTransferWithItems([item(source)]), 'left', 'compare');
    assert.ok(file);
    assert.equal(file.type, mime);
    assert.match(file.name, new RegExp(`^compare-left-\\d+\\.${mime === 'image/jpeg' ? 'jpg' : mime.slice(6)}$`));
    assert.deepEqual(new Uint8Array(await file.arrayBuffer()), new Uint8Array([1, 2, 3]));
    const fromFiles = extractClipboardImage(dataTransferWithFiles([source]), 'right', 'compare');
    assert.ok(fromFiles);
    assert.match(fromFiles.name, /^compare-right-\d+\./);
  }
  assert.equal(extractClipboardImage(dataTransferWithItems([{ kind: 'string', type: 'text/plain', getAsFile: () => null }]), 'left', 'compare'), null);
  assert.equal(extractClipboardImage(dataTransferWithFiles([new File(['hello'], 'note.txt', { type: 'text/plain' })]), 'left', 'compare'), null);
  assert.equal(extractClipboardImage(null, 'left', 'compare'), null);
});
