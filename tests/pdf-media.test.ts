import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { moviesIn, pdfObjects } from '../server/pdf-media.ts';

// A PDF as pdfTeX writes one: some objects plain, others packed into a compressed object stream.
function objStm(objs: [number, string][]): string {
  let head = '';
  let body = '';
  for (const [n, text] of objs) { head += `${n} ${body.length} `; body += `${text}\n`; }
  const data = zlib.deflateSync(Buffer.from(head + body, 'latin1'));
  return `30 0 obj\n<< /Type /ObjStm /N ${objs.length} /First ${head.length} /Length ${data.length} /Filter /FlateDecode >>\nstream\n${data.toString('latin1')}\nendstream\nendobj\n`;
}

const pdf = Buffer.from(
  '%PDF-1.5\n' +
  '1 0 obj\n<< /Type /Catalog >>\nendobj\n' +
  objStm([
    [15, '<< /Type /Annot /Subtype /Movie /T (mmdefaultlabel1) /Movie << /F (clip.mp4) /Poster true >> /A << >> /Rect [0 0 10 10] >>'],
    [16, '<< /Type /Annot /Subtype /Movie /T (mmdefaultlabel2) /Movie << /F (videos/my\\(1\\).mp4) >> /A << /Mode /Repeat /ShowControls true >> /Rect [0 0 10 10] >>'],
    [18, '<< /Type /Annot /Subtype/Widget /FT/Btn /T (wid@mmdefaultlabel2) /AA <</PO 17 0 R>> >>'],
    [19, '<< /Type /Annot /Subtype /Movie /T (x) /Movie 20 0 R /A << >> >>'],
    [20, '<< /F << /Type /Filespec /F (plain.webm) /UF <FEFF0075006E0069002E006D00700034> >> >>'],
  ]) +
  '%%EOF\n',
  'latin1',
);

assert.equal(pdfObjects(pdf).get(1), '<< /Type /Catalog >>');
assert.deepEqual(moviesIn(pdf), {
  '15R': { file: 'clip.mp4', poster: true, loop: false, autostart: false, controls: false },
  '16R': { file: 'videos/my(1).mp4', poster: false, loop: true, autostart: true, controls: true },
  '19R': { file: 'uni.mp4', poster: false, loop: false, autostart: false, controls: false },
});

console.log('pdf-media: ok');
