import { Cable } from 'lucide-react';
import type { ModelConnection } from '../../lib/model-connections';
import { PROVIDER_PRESETS } from '../../lib/runtime-providers';
import codex from '../../assets/connection-icons/codex-color.svg';
import pi from '../../assets/connection-icons/pi.svg';
import claude from '../../assets/connection-icons/claudecode-color.svg';
import copilot from '../../assets/connection-icons/githubcopilot.svg';
import deepseek from '../../assets/connection-icons/deepseek-color.svg';
import openai from '../../assets/connection-icons/openai.svg';
import openrouter from '../../assets/connection-icons/openrouter.svg';
import zhipu from '../../assets/connection-icons/zhipu-color.svg';
import kimi from '../../assets/connection-icons/kimi-color.svg';
import minimax from '../../assets/connection-icons/minimax-color.svg';
import google from '../../assets/connection-icons/google-color.svg';
import ollama from '../../assets/connection-icons/ollama.svg';
import zai from '../../assets/connection-icons/zai.svg';

const marks = new Map(Object.entries({
  codex, pi, 'claude-code': claude, copilot, 'github-copilot': copilot,
  deepseek, openai, openrouter, zhipu, google, ollama, zai, 'glm-coding': zhipu, 'glm-coding-intl': zai,
  moonshot: kimi, 'moonshot-intl': kimi, 'kimi-code': kimi, 'kimi-code-intl': kimi, minimax, 'minimax-intl': minimax,
}));
const monochrome = new Set([pi, copilot, openai, openrouter, ollama, zai]);

function logoKey(source: ModelConnection) {
  if (source.local) return source.local;
  if (source.kind === 'account') return source.service === 'GitHub Copilot' ? 'copilot' : 'openai';
  return PROVIDER_PRESETS.find(p => p.name === source.service)?.id ?? 'custom';
}

/** Decorative. The accompanying service or runtime name is the accessible label. */
export default function ConnectionLogo({ source, size = 20 }: { source: string | ModelConnection; size?: number }) {
  const key = typeof source === 'string' ? source : logoKey(source);
  const mark = marks.get(key);
  if (!mark) return <Cable size={size} strokeWidth={1.7} aria-hidden />;
  const style = { width: size, height: size, flex: 'none', display: 'inline-block' };
  if (monochrome.has(mark)) return <span data-connection-logo={key} aria-hidden="true"
    style={{ ...style, mask: `url("${mark}") center / contain no-repeat`, backgroundColor: 'currentColor' }} />;
  return <img src={mark} style={style} data-connection-logo={key} alt="" aria-hidden="true" draggable={false} />;
}
