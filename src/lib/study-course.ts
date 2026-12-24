import type { StudySection } from './study-source';
import type { TutorInput, TutorReply } from './study-tutor';
import { createStudyCard, type StudyCard } from './study-cards';

export type StudyTurn = {
  at: number;
  intent: TutorInput['intent'];
  answer: string;
  reply: Omit<TutorReply, 'card'>;
  assisted: boolean;
};

export interface Lesson {
  read?: boolean;
  passed?: boolean;
  question?: string;
  assisted?: boolean;
  turns: StudyTurn[];
  points: Record<string, { at: number; result: 'retry' | 'independent' | 'assisted' }>;
}

export interface Course {
  version: number;
  revision: string;
  current: string;
  goal: string;
  model: string;
  autoAdvance?: boolean;
  lessons: Record<string, Lesson>;
  cards: StudyCard[];
}

export function newCourse(revision: string, first: string): Course {
  return { version: 0, revision, current: first, goal: '', model: '', lessons: {}, cards: [] };
}

export const lessonAt = (book: Course, id: string): Lesson => book.lessons[id] ?? { turns: [], points: {} };

export function selectLesson(book: Course, id: string, patch: Partial<Lesson> = {}): Course {
  return { ...book, current: id, lessons: { ...book.lessons, [id]: { ...lessonAt(book, id), ...patch } } };
}

/** Old evidence survives undo, but can't advance a replacement passage. */
export function resumeCourse(saved: Course, sections: StudySection[]): Course {
  if (sections.some(s => s.id === saved.current)) return saved;
  const next = sections.find(s => saved.lessons[s.id]?.question)
    ?? sections.find(s => !saved.lessons[s.id]?.passed) ?? sections[0];
  return { ...saved, current: next?.id ?? '' };
}

export function nextLesson(book: Course, sections: StudySection[]) {
  const pivot = sections.findIndex(s => s.id === book.current);
  const rest = [...sections.slice(pivot + 1), ...sections.slice(0, pivot)];
  return rest.find(s => !book.lessons[s.id]?.passed);
}

export function tutorContext(book: Course, section: StudySection, title: string, lang: TutorInput['lang'],
  intent: TutorInput['intent'], answer: string, sections: StudySection[]): TutorInput {
  const current = lessonAt(book, section.id);
  const history: TutorInput['history'] = [];
  for (const turn of current.turns.slice(-5)) {
    if (turn.answer) history.push({ role: 'user', text: turn.answer.slice(0, 1200) });
    history.push({ role: 'assistant', text: [turn.reply.message.slice(-1600), turn.reply.question].join('\n') });
  }
  // A short record of independent work survives the recent-turn window.
  // Keep evidence from other lessons separate so it cannot pass this one.
  const evidence = sections.flatMap(s => Object.entries(book.lessons[s.id]?.points ?? {})
    .map(([point, value]) => ({ point, id: s.id, ...value }))).sort((a, b) => b.at - a.at);
  const weakPoints = evidence.filter(p => p.result !== 'independent').slice(0, 5).map(p => p.point);
  const independent = evidence.filter(p => p.result === 'independent');
  const course = {
    position: sections.findIndex(s => s.id === section.id) + 1,
    total: sections.length,
    passed: sections.filter(s => book.lessons[s.id]?.passed).length,
    demonstratedHere: independent.filter(p => p.id === section.id).slice(0, 10).map(p => p.point),
    demonstratedElsewhere: independent.filter(p => p.id !== section.id).slice(0, 5).map(p => p.point),
  };
  return { course, book: title, section: { title: section.title, text: section.text, page: section.page,
      contextBefore: section.contextBefore, contextAfter: section.contextAfter },
    lang, goal: book.goal, question: current.question ?? '', assisted: current.assisted, history, intent, answer, weakPoints };
}

/** Only a graded answer advances the syllabus. A hint or side question
 * leaves the exact exercise available after a restart. */
export function recordTurn(book: Course, input: TutorInput, reply: TutorReply, at: number): Course {
  const lesson = lessonAt(book, book.current);
  const graded = input.intent === 'answer';
  const help = input.intent === 'hint' || input.intent === 'ask';
  const assisted = !!lesson.assisted;
  if ((graded && !lesson.question) || (reply.verdict === 'complete' && (!graded || assisted))
      || (!help && reply.verdict !== 'complete' && !reply.question.trim())) {
    throw new Error('Invalid lesson transition');
  }
  const passed = graded && reply.verdict === 'complete';
  const question = help ? lesson.question : passed ? undefined : reply.question;
  const points = { ...lesson.points };
  if (graded && reply.point.trim()) {
    const result = reply.verdict === 'retry' ? 'retry' : assisted ? 'assisted' : 'independent';
    const point = reply.point.trim();
    if (point !== '__proto__') points[point] = { at, result };
  }
  const turn: StudyTurn = { at, intent: input.intent, answer: input.answer, assisted,
    reply: { message: reply.message, point: reply.point, question: question ?? '', verdict: reply.verdict } };
  const updated = selectLesson(book, book.current, { passed, question, points, assisted: help,
    turns: [...lesson.turns, turn] });
  const card = reply.card;
  if (card?.front.trim() && card.back.trim() && !book.cards.some(c =>
    c.sectionId === book.current && c.front.trim() === card.front.trim())) {
    updated.cards = [...book.cards, createStudyCard(book.current, card.front.trim(), card.back.trim(), at)];
  }
  return updated;
}
