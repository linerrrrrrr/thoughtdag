import type { CardFormat } from './drafts';

// Keep the decision local. An ordinary message never grants a write capability.
// Split mixed requests so "keep the title, change the body" is still actionable.
const question = /^(?:请问|请教|请解释|能否解释|能解释|解释|介绍一下|我想知道|教我|告诉我|讨论|请?评价|你觉得|你认为|什么|为什么|怎么|如何|是否|要不要)|(?:怎么|如何|是否)(?:去|来|才|才能|可以|能)?(?:制作|创建|生成|制卡|修改|编辑|做|改|加|删除|排版|保存)|(?:是什么|怎么样|怎么看|如何|有什么建议|有何建议|有问题吗|合理吗|合适吗|好吗|好不好|有必要吗)[？?。]?$/;
const questionEn = /^(?:what|why|how|should i|can i|could i|would it|is |are |do you think|did i)\b|\b(?:explain|describe|suggest|teach me|tell me) (?:why|what|how|whether|if)\b/i;
const report = /^(?:我|你|刚刚|刚才|已经|上次).{0,10}(?:做|改|写|加|删|排|保存|修改|更新|调整|制作)[完过了]|\bI (?:have |already |just )?(?:added|edited|made|saved|changed|updated|created)\b/i;
const negative = /(?:不是让你|不要|先别|别[给做改动写]|无需|不必|先不|不用|只问|只说|仅讨论|暂时不|不需要|不想|禁止)|\b(?:do not|don't|never|no changes?|without (?:changing|editing)|just discuss)\b/i;
const make = /制卡|(?:做|整理|制[作成]|写|生成|创建|新建|变成|转成|归纳|总结|设计|画|输出|给我|来一张|想要).{0,60}(?:卡片|卡牌|[词汇识念习忆答题语字式读记算解]卡|一张卡|卡[。！!？?]?$)|\b(?:make|create|design|generate|write|build|turn|summari[sz]e|prepare)\b.{0,70}\b(?:flash[ -]?)?cards?\b/i;
const content = /修改|改[一成为下掉写动好进]|改.{0,24}[为成]|重写|重做|润色|补充|添加|增加|[补加写做画换][个一二两三四五几些张页段行句上入点粗深成0-9]|删[除掉减去]|去掉|完善|插入|替换|换[为掉下]|扩[写充]|缩短|合并|拆分|翻译[成为]|生成|新[增建]|清空|整理成|把.{1,24}改|^(?:请|帮我|只|直接|再)?改/;
const layout = /重排|排[版列]|重新排|美化|调[整成为]|移[动到除]|[向往][上下左右]|互换|对调|放[大到在]|缩小|设[为成置]|变[成为大小粗]|提[高亮]|对齐|居中|用.{0,5}色|[大小短长亮暗深浅粗细]一?点/;
const editEn = /\b(?:edit|revise|change|rewrite|add|make|correct|fix|update|replace|remove|delete|insert|move|reorder|style|set|translate|shorten|expand|append|generate|resize|redesign|rephrase|rearrange|bold|align|centre|center|create)\b/i;

function directed(part: string, editing: boolean) {
  if (question.test(part) || questionEn.test(part) || report.test(part)) return false;
  const creation = make.exec(part);
  if (creation) return !negative.test(part.slice(0, creation.index + 1));
  return editing && !negative.test(part) && (content.test(part) || layout.test(part) || editEn.test(part));
}

export function cardIntent(text: string, editing: boolean): { write: boolean; format: CardFormat } | undefined {
  const request = text.trim().replace(/\x60[^\x60]*\x60|“[^”]*”|「[^」]*」|"[^"]*"/g, '…');
  const write = request.split(/[，,。；;\n]/).some(part => directed(part.trim(), editing));
  if (!editing && !write) return;
  return { write, format: /docx|\bword\s+(?:document|file)\b|word\s*文档|文档卡/i.test(request) ? 'docx' : 'pptx' };
}
