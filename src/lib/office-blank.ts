import JSZip from 'jszip';
import { officeMime } from './office-formats';

const root = 'http://schemas.openxmlformats.org/';
const relationships = root + 'officeDocument/2006/relationships';
const packageNamespace = root + 'package/2006/';
const header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const mime = 'application/vnd.openxmlformats-officedocument.';
const slideAttrs = `xmlns:p="${root}presentationml/2006/main" xmlns:a="${root}drawingml/2006/main" xmlns:r="${relationships}"`;

/** Build native, editable packages from source. Relationship IDs are local to each part. */
export async function blankPackage(format: 'xlsx' | 'pptx'): Promise<Blob> {
  const zip = new JSZip();
  const overrides: string[] = [];
  function part(name: string, kind: string, xml: string) {
    overrides.push(`<Override PartName="/${name}" ContentType="${mime}${kind}+xml"/>`);
    zip.file(name, header + xml);
  }
  function links(source: string, refs: Record<string, string | string[]>) {
    const targets = Object.entries(refs).flatMap(([kind, files]) =>
      [files].flat().map(target => [kind, target]));
    const entries = targets.map(([kind, target], index) =>
      `<Relationship Id="rId${index + 1}" Type="${relationships}/${kind}" Target="${target}"/>`);
    const path = source.replace(/([^/]*)$/, '_rels/$1.rels');
    zip.file(path, header + `<Relationships xmlns="${packageNamespace}relationships">${entries.join('')}</Relationships>`);
  }

  if (format === 'xlsx') {
    const ns = root + 'spreadsheetml/2006/main';
    links('', { officeDocument: 'xl/workbook.xml' });
    part('xl/workbook.xml', 'spreadsheetml.sheet.main',
      `<workbook xmlns="${ns}" xmlns:r="${relationships}"><sheets>
        <sheet name="Sheet1" sheetId="1" r:id="rId1"/>
      </sheets><calcPr calcId="0" fullCalcOnLoad="1"/></workbook>`);
    links('xl/workbook.xml', { worksheet: 'worksheets/sheet1.xml' });
    part('xl/worksheets/sheet1.xml', 'spreadsheetml.worksheet',
      `<worksheet xmlns="${ns}"><sheetData/></worksheet>`);
  } else {
    const tree = `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    </p:spTree>`;
    const titleTree = tree.replace('</p:spTree>', titlePlaceholder(2, 'ctrTitle', 1450000, 2300000, 4400)
      + titlePlaceholder(3, 'subTitle', 3850000, 1300000, 2600) + '</p:spTree>');
    links('', { officeDocument: 'ppt/presentation.xml' });
    part('ppt/presentation.xml', 'presentationml.presentation.main',
      `<p:presentation ${slideAttrs}>
        <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
        <p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst>
        <p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/>
      </p:presentation>`);
    links('ppt/presentation.xml', { slideMaster: 'slideMasters/slideMaster1.xml', slide: 'slides/slide1.xml' });
    part('ppt/slides/slide1.xml', 'presentationml.slide',
      `<p:sld ${slideAttrs}><p:cSld>${titleTree}</p:cSld></p:sld>`);
    links('ppt/slides/slide1.xml', { slideLayout: '../slideLayouts/slideLayout1.xml' });
    part('ppt/slideLayouts/slideLayout1.xml', 'presentationml.slideLayout',
      `<p:sldLayout ${slideAttrs} type="title" preserve="1"><p:cSld name="Title">${titleTree}</p:cSld></p:sldLayout>`);
    part('ppt/slideLayouts/slideLayout2.xml', 'presentationml.slideLayout',
      `<p:sldLayout ${slideAttrs} type="blank" preserve="1"><p:cSld name="Blank">${tree}</p:cSld></p:sldLayout>`);
    links('ppt/slideLayouts/slideLayout1.xml', { slideMaster: '../slideMasters/slideMaster1.xml' });
    links('ppt/slideLayouts/slideLayout2.xml', { slideMaster: '../slideMasters/slideMaster1.xml' });
    part('ppt/slideMasters/slideMaster1.xml', 'presentationml.slideMaster',
      `<p:sldMaster ${slideAttrs}><p:cSld>${tree}</p:cSld>
        <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3"
          accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
        <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/><p:sldLayoutId id="2147483650" r:id="rId2"/></p:sldLayoutIdLst>
      </p:sldMaster>`);
    links('ppt/slideMasters/slideMaster1.xml', { slideLayout: ['../slideLayouts/slideLayout1.xml', '../slideLayouts/slideLayout2.xml'],
      theme: '../theme/theme1.xml' });
    part('ppt/theme/theme1.xml', 'theme', blankTheme());
  }
  zip.file('[Content_Types].xml', header + `<Types xmlns="${packageNamespace}content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>${overrides.join('')}</Types>`);
  return zip.generateAsync({ type: 'blob', mimeType: officeMime(format), compression: 'DEFLATE' });
}

function titlePlaceholder(id: number, role: 'ctrTitle' | 'subTitle', y: number, height: number, size: number) {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${role}"/><p:cNvSpPr/><p:nvPr>
    <p:ph type="${role}" idx="${id - 2}"/></p:nvPr></p:nvSpPr>
    <p:spPr><a:xfrm><a:off x="914400" y="${y}"/><a:ext cx="10363200" cy="${height}"/></a:xfrm>
      <a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
    <p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle><a:lvl1pPr algn="ctr"><a:defRPr sz="${size}"/></a:lvl1pPr></a:lstStyle>
      <a:p><a:endParaRPr sz="${size}"/></a:p></p:txBody></p:sp>`;
}

function blankTheme() {
  const scheme = { dk1: '000000', lt1: 'FFFFFF', dk2: '283342', lt2: 'F2F4F7',
    accent1: '3465A4', accent2: 'B45309', accent3: '007D68', accent4: '8856A7', accent5: 'A63356',
    accent6: '458CAA', hlink: '1653B9', folHlink: '6A3998' };
  const colors = Object.entries(scheme).map(([key, value]) =>
    `<a:${key}><a:srgbClr val="${value}"/></a:${key}>`).join('');
  const font = '<a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/>';
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const lines = [6350, 12700, 19050].map(width => `<a:ln w="${width}">${fill}<a:prstDash val="solid"/></a:ln>`).join('');
  return `<a:theme xmlns:a="${root}drawingml/2006/main" name="Default"><a:themeElements>
    <a:clrScheme name="Default">${colors}</a:clrScheme>
    <a:fontScheme name="Default"><a:majorFont>${font}</a:majorFont><a:minorFont>${font}</a:minorFont></a:fontScheme>
    <a:fmtScheme name="Default"><a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst>
      <a:lnStyleLst>${lines}</a:lnStyleLst><a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst>
      <a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst></a:fmtScheme>
  </a:themeElements></a:theme>`;
}
