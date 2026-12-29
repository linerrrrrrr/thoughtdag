import { fmt, t } from '../../i18n';
import type { MindMapTopicData } from '../../types';

// Display the decision next to its topic. Edge labels can overlap where
// many independent directions and summaries converge on a single parent.
export function researchLabel(record: MindMapTopicData['research'], mark?: MindMapTopicData['researchMark']) {
  const status = mark ?? record?.verdict;
  if (!status) return '';
  if (!record) return t(`research.${status}`);
  const stamp = fmt(t('research.record'), { n: record.round });
  return [stamp, record.seat !== 'chair' && record.seat, t(`research.${status}`)].filter(Boolean).join(' · ');
}
