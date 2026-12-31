import { actions } from '../../../runtime/agents/canvas-actions.mjs';
import { same, sameContent } from '../../store/node-content';
import type { StoreState } from '../../store/types';
import type { ThoughtNode } from '../../types';
import { incomingContextEdges, isSingleNodeReference } from '../graph';
import { resolveNodeNumberReferences } from '../node-numbers';
import { condenseGuard } from '../condense-guard';
import { draftSelection, executionDetails, finishedDialogue, loadDraftModels } from './canvas-draft';
import { incoming } from './canvas-query';
import { fail, ui, type Context } from './canvas-operations';
import { submitRun, type DialogueStep } from './canvas-workflow';

export function checkSelection(node: ThoughtNode) {
  const { model } = executionDetails(node.data);
  if (!model) return fail('Select a model with canvas_model first.');
  draftSelection({ model, ...node.data.agentOptions });
  return executionDetails(node.data);
}

export function dialogueInputs(state: StoreState, node: ThoughtNode, body = node.data.initialDraftText ?? '') {
  // Empty parents have no compiled answer yet. Include their dependency
  // explicitly. An association never introduces a scheduling dependency.
  const ids = new Set<string>();
  const wires = [];
  const visited = new Set<string>();
  const queue = [node.id];
  for (const target of queue) {
    if (visited.has(target)) continue;
    visited.add(target);
    for (const edge of incomingContextEdges(target, state.edges)) {
      if (edge.source === node.id) continue;
      ids.add(edge.source);
      wires.push([edge.id, edge.source, edge.target, edge.sourceHandle, edge.targetHandle, edge.data]);
      if (!isSingleNodeReference(edge)) queue.push(edge.source);
    }
  }
  const refs = resolveNodeNumberReferences(body, state.nodes, state.edges);
  for (const ref of refs.nodes) ids.add(ref.id);
  if (ids.has(node.id)) fail('A draft cannot reference itself.');
  return { nodes: state.nodes.filter(n => ids.has(n.id)), wires, mentions: refs.nodes.map(n => n.id) };
}

export function requireReadyInput(c: Context, input: ThoughtNode) {
  if (!c.visible(input)) fail('An input is out of scope. Request canvas_access for its geometry.');
  if (input.data.isLoading || input.data.initialDraftText !== undefined) {
    fail('An input is running or unsent. Wait or include the draft in canvas_dispatch.');
  }
  if (!input.data.stepKind && !finishedDialogue(input.data)) fail('An input failed or is unfinished. Check canvas_status.');
}

function assertAcyclic(steps: DialogueStep[]) {
  const waiting = new Set(steps.map(s => s.node.id));
  while (waiting.size) {
    const before = waiting.size;
    for (const step of steps) if (!step.dependencies.some(id => waiting.has(id))) waiting.delete(step.node.id);
    if (waiting.size === before) fail('Cyclic draft dependencies. Change the connections or send one draft separately.');
  }
}

export async function dispatchPlan(c: Context, input: unknown, settings: () => string, warning: string) {
  const { nodeNumbers, concurrency = 1 } = actions.canvas_dispatch.schema.parse(input);
  const targets = c.many(nodeNumbers);
  const group = new Set(targets.map(n => n.id));
  await loadDraftModels(undefined);
  c.checkCurrent();
  const preferences = settings();
  const previews: object[] = [], review: string[] = [warning];
  const steps = targets.map((node): DialogueStep => {
    const d = node.data, question = d.initialDraftText;
    if (d.stepKind || d.digestOf || d.archived || d.question || d.askedAt || d.responses.length || !question?.trim()) {
      return fail('Batch sends require nonempty unsent Chat or Agent drafts.');
    }
    const execution = checkSelection(node);
    const before = dialogueInputs(c.state, node);
    const dependencies = before.nodes.filter(n => group.has(n.id));
    for (const parent of before.nodes) if (!group.has(parent.id)) requireReadyInput(c, parent);
    const { tokens, images } = incoming(c, node);
    const numbers = before.nodes.map(n => n.data.nodeNumber);
    previews.push({ nodeNumber: d.nodeNumber, ...execution, dependsOn: dependencies.map(n => n.data.nodeNumber),
      sources: numbers, tokens, images, characters: question.length });
    review.push(['#' + d.nodeNumber, execution.kind, execution.model, execution.effort, execution.fast ? 'Fast' : ''].filter(Boolean).join(' · ')
      + '\n' + ui('输入节点 ', 'Input nodes ') + (numbers.map(n => '#' + n).join(', ') || '—')
      + '\n' + question);
    return {
      node, dependencies: dependencies.map(n => n.id),
      submit: live => live.editQuestion(node.id, question),
      valid(live) {
        const candidate = live.nodes.find(n => n.id === node.id);
        if (!candidate || !c.visible(candidate) || c.blocker(candidate) || condenseGuard() || preferences !== settings()
          || !sameContent(d, candidate.data) || !same(execution, checkSelection(candidate))) return false;
        const actual = dialogueInputs(live, candidate);
        // New upstream answers are expected. Edits to the approved input
        // set, draft, settings or unrelated material invalidate the send.
        if (!same(actual.wires, before.wires) || !same(actual.mentions, before.mentions) || actual.nodes.length !== before.nodes.length) return false;
        return before.nodes.every(old => {
          const current = actual.nodes.find(n => n.id === old.id);
          return current && c.visible(current) && !current.data.isLoading &&
            (group.has(old.id) || sameContent(current.data, old.data) && same(current.data.attachments, old.data.attachments));
        });
      },
    };
  });
  assertAcyclic(steps);
  return c.plan(targets, { steps: previews, concurrency }, () => submitRun(c, steps, concurrency), {
    check: () => preferences === settings() && targets.every((n, i) => {
      const current = c.checkCurrent().nodes.find(m => m.id === n.id);
      return current && same(executionDetails(current.data), executionDetails(steps[i].node.data));
    }),
    review: ui('按连线顺序发送，最多同时运行 ', 'Send in dependency order. Maximum concurrent requests ') +
      concurrency + '\n' + ui('上游的新回答会传给下游，请保持画布和本轮对话开启。', 'New answers feed later prompts. Keep this canvas and turn active.') + '\n\n' + review.join('\n\n'),
  });
}
