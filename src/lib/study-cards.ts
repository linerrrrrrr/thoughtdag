export interface StudyCard {
  id: string;
  sectionId: string;
  front: string;
  back: string;
  due: number;
  intervalDays: number;
  reviews: number;
  lapses: number;
  lastReview?: number;
}

export type StudyRating = 'again' | 'hard' | 'good' | 'easy';

export function createStudyCard(sectionId: string, front: string, back: string, now = Date.now()): StudyCard {
  return {
    id: crypto.randomUUID(), sectionId, front: front.trim(), back: back.trim(),
    due: now, intervalDays: 0, reviews: 0, lapses: 0,
  };
}

// Reviews are scheduled from the actual attempt, never from an overdue date.
// Calendar days preserve the local study hour across daylight-saving changes.
// A missed card instead gets a short, elapsed-time relearning step.
export function reviewStudyCard(card: StudyCard, rating: StudyRating, now = Date.now()): StudyCard {
  const days = card.intervalDays;
  const intervalDays = Math.min(365, {
    again: 0,
    hard: Math.max(1, Math.round(days * 1.2)),
    good: Math.max(2, Math.round(days * 2.4)),
    easy: Math.max(4, Math.round(days * 3.2)),
  }[rating]);
  const next = new Date(now);
  const due = intervalDays ? next.setDate(next.getDate() + intervalDays) : now + 10 * 60_000;
  return {
    ...card, due, intervalDays, lastReview: now,
    reviews: card.reviews + 1, lapses: card.lapses + Number(rating === 'again'),
  };
}

export function studyQueue(cards: readonly StudyCard[], now: number) {
  const ordered = [...cards].sort((a, b) => a.due - b.due);
  const due = ordered.filter(card => card.due <= now);
  return { ordered, due, next: ordered[due.length] };
}
