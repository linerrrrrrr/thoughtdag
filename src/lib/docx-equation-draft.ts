import type { DocxEquationCapture } from './docx-equation-native';

type DraftSource = Pick<DocxEquationCapture, 'sourceXml' | 'version' | 'instanceToken'>;
export type EquationDraftOrigin = { baseXml: string | null; baseVersion: string | null; instanceToken: string | null };
export type StoredEquationDraft = EquationDraftOrigin & { xml: string; fieldId: string };

/** Opaque versions and host tokens are compared exactly, never interpreted as
 * positions. An identical formula can move into another formula's old range. */
export function equationDraftOrigin(capture: DraftSource): EquationDraftOrigin {
  return { baseXml: capture.sourceXml || null, baseVersion: capture.version, instanceToken: capture.instanceToken };
}

export function equationDraftConflicts(origin: EquationDraftOrigin, capture: DraftSource): boolean {
  return origin.baseXml !== (capture.sourceXml || null)
    || origin.baseVersion !== capture.version || origin.instanceToken !== capture.instanceToken;
}

/** Legacy records retain their XML but require an explicit choice before
 * applying, because they cannot prove which native document version they saw. */
export function readEquationDraft(value: string | undefined): StoredEquationDraft | undefined {
  if (!value) return;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || !('xml' in parsed) || typeof parsed.xml !== 'string'
      || !('baseXml' in parsed) || (parsed.baseXml !== null && typeof parsed.baseXml !== 'string')) return;
    return {
      xml: parsed.xml, baseXml: parsed.baseXml,
      fieldId: 'fieldId' in parsed && typeof parsed.fieldId === 'string' ? parsed.fieldId : '',
      baseVersion: 'baseVersion' in parsed && typeof parsed.baseVersion === 'string' ? parsed.baseVersion : null,
      instanceToken: 'instanceToken' in parsed && typeof parsed.instanceToken === 'string' ? parsed.instanceToken : null,
    };
  } catch { return; }
}
