import type { AnswerAssets } from '../types';
import type { StoreState } from '../store/types';
import { countTokens } from '../utils';
import { makeNode } from './import-chat';
import { placeNewNodes } from './layout';
import { newNodeWidth } from './node-geometry';

type InsertionState = Pick<StoreState, 'nodes' | 'edges' | 'setNodes' | 'pushHistory' | 'logEvent'>;

interface AnsweredNode {
  question: string;
  answer: string;
  displayName?: string;
  assets?: AnswerAssets;
  sourceNumber?: number;
}

/** Insert a completed pair in one history step. No prompt, mention wiring,
 * inherited session, selection change or background generation. */
export function insertAnsweredNode(state: InsertionState, near: { x: number; y: number }, input: AnsweredNode) {
  const { question, answer, assets, displayName, sourceNumber } = input;
  const node = makeNode(question, answer);
  node.width = newNodeWidth(state.nodes);
  node.data = {
    ...node.data, questions: [question], isCollapsed: false, createdAt: new Date().toISOString(),
    tokenCount: countTokens(question + answer),
    ...(displayName && { displayName }),
    insertedAnswers: [{ origin: sourceNumber ? 'material' : 'assistant', assets }],
  };
  const nodes = placeNewNodes([...state.nodes, node], state.edges, [node.id], near);
  state.pushHistory();
  state.setNodes(nodes);
  state.logEvent('insert-qa', node.id, { ...(sourceNumber ? { sourceNumber } : {}), chars: answer.length });
  state.pushHistory();
  return node.id;
}
