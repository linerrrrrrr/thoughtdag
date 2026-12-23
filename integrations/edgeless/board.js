// Runs only in the editor frame. Do not register Lit elements in the React host.
import '@toeverything/theme/style.css'
import { effects as registerBlocks } from '@blocksuite/blocks/effects'
import { effects as registerPresets } from '@blocksuite/presets/effects'
import { EdgelessEditor, createEmptyDoc } from '@blocksuite/presets'
import { DocModeExtension } from '@blocksuite/blocks'
import { Text } from '@blocksuite/store'
import * as Y from 'yjs'

registerBlocks()
registerPresets()

function encode(bytes) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  }
  return btoa(binary)
}
const decode = data => Uint8Array.from(atob(data), c => c.charCodeAt(0))

window.openBoard = async (saved, graph, changed) => {
  const { doc } = createEmptyDoc()
  doc.load()
  // Map keys are native IDs. Deleted notes stay deleted on subsequent imports.
  const links = doc.spaceDoc.getMap('thoughtdag:nodes')
  if (saved) {
    for (const { key, type, data } of saved.assets) {
      await doc.blobSync.set(key, new Blob([decode(data)], { type }))
    }
    Y.applyUpdate(doc.spaceDoc, decode(saved.update))
  } else {
    const page = doc.addBlock('affine:page', {})
    doc.addBlock('affine:surface', {}, page)
  }
  const surface = doc.getBlockByFlavour('affine:surface')[0]
  if (!doc.root || !surface) throw Error('Missing board root or surface')

  function append({ nodes, edges }) {
    const added = new Set()
    doc.transact(() => {
      for (const { id, x, y, title, excerpt } of nodes) {
        if (links.has(id)) continue
        const note = doc.addBlock('affine:note', { xywh: JSON.stringify([x,y,360,96]) }, doc.root.id)
        doc.addBlock('affine:paragraph', { text: new Text(title), type: 'h4' }, note)
        if (excerpt) doc.addBlock('affine:paragraph', { text: new Text(excerpt) }, note)
        links.set(id, { note, x, y })
        added.add(id)
      }
    })
    // Yjs publishes block models to the store only after the transaction closes.
    doc.transact(() => {
      for (const edge of edges) {
        if (!added.has(edge.source) && !added.has(edge.target)) continue
        const a = links.get(edge.source), b = links.get(edge.target)
        if (!a || !b || !doc.getBlock(a.note) || !doc.getBlock(b.note)) continue
        const dx = b.x - a.x, dy = b.y - a.y
        const position = Math.abs(dx) > Math.abs(dy)
          ? [dx > 0 ? 1 : 0, 0.5] : [0.5, dy > 0 ? 1 : 0]
        surface.addElement({
          type: 'connector', source: { id: a.note, position },
          target: { id: b.note, position: position.map(n => 1 - n) },
        })
      }
    })
    return added.size
  }
  if (!saved && !append(graph)) {
    const note = doc.addBlock('affine:note', {}, doc.root.id)
    doc.addBlock('affine:paragraph', {}, note)
  }
  doc.resetHistory()
  const editor = new EdgelessEditor()
  editor.specs = [...editor.specs, DocModeExtension({
    getPrimaryMode: () => 'edgeless', getEditorMode: () => 'edgeless',
    setPrimaryMode() {}, setEditorMode() {}, togglePrimaryMode: () => 'edgeless',
    onPrimaryModeChange: () => ({ dispose() {} }),
  })]
  editor.doc = doc
  doc.spaceDoc.on('update', changed)
  document.body.append(editor)
  await editor.updateComplete
  if (!saved) changed()
  return {
    append,
    positions() {
      const result = []
      for (const [id, source] of links) {
        const model = doc.getBlock(source.note)?.model
        if (!model) continue
        const [x,y] = JSON.parse(model.xywh)
        if (Number.isFinite(x) && Number.isFinite(y) && (x !== source.x || y !== source.y)) {
          result.push({ id, x, y, fromX: source.x, fromY: source.y })
        }
      }
      return result
    },
    acknowledge(moves) {
      for (const { id, x, y } of moves) links.set(id, { ...links.get(id), x, y })
    },
    async snapshot() {
      const update = encode(Y.encodeStateAsUpdate(doc.spaceDoc))
      const assets = []
      for (const key of await doc.blobSync.list()) {
        const blob = await doc.blobSync.get(key)
        if (!blob) throw Error('Missing board asset')
        assets.push({ key, type: blob.type, data: encode(new Uint8Array(await blob.arrayBuffer())) })
      }
      return { update, assets }
    },
  }
}
