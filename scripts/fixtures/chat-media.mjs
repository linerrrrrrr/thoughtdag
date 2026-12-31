export const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

// Run inside the browser so every surface sees the same self-contained,
// wide illustration. The one-pixel fixture remains distinct from it.
export function algebraDiagram() {
  const canvas = document.createElement('canvas');
  canvas.width = 480;
  canvas.height = 206;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f4f6fb';
  ctx.fillRect(0, 0, 480, 206);
  ctx.lineWidth = 3;
  for (const [color, x, y, endX, endY] of [
    ['#a5adbd', 20, 174, 262, 174], ['#a5adbd', 50, 16, 50, 194],
    ['#7258dc', 50, 19, 243, 174], ['#008179', 50, 174, 243, 19],
  ]) {
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(endX, endY);
    ctx.stroke();
  }
  ctx.fillStyle = '#263249';
  ctx.beginPath();
  ctx.arc(146.5, 96.5, 7, 0, 2 * Math.PI);
  ctx.fill();
  ctx.font = '28px sans-serif';
  ctx.fillStyle = '#7258dc';
  ctx.fillText('x + y = 2', 301, 81);
  ctx.fillStyle = '#008179';
  ctx.fillText('x − y = 0', 301, 138);
  return canvas.toDataURL();
}

export function generatedImageEvents() {
  const item = { type: 'image_generation_call', id: 'ig_example' };
  return [
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.image_generation_call.partial_image', output_index: 0, item_id: item.id, partial_image_index: 0,
      partial_image_b64: pixel.split(',')[1] },
    { type: 'response.output_item.done', output_index: 0, item: { ...item, status: 'completed', result: pixel.split(',')[1] } },
  ];
}
