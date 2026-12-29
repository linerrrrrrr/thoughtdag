import { memo, useId, useState } from 'react';
import Markdown from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import en from '../../../README.md?raw';
import zh from '../../../README_ZH.md?raw';
import demoEn from '../../../docs/hero-demo-en.gif?url';
import demoZh from '../../../docs/hero-demo-zh.gif?url';
import supporter from '../../../docs/supporters/support-thoughtdag.svg?url';
import { useI18n, useT, type Lang } from '../../i18n';
import './ProjectReadme.css';

const documents = { zh, en };
const repository = 'https://github.com/chenxiachan/thoughtdag/blob/main/';

// Keep the reader offline until a link is explicitly followed.
const images = new Map([
  ['public/favicon.svg', import.meta.env.BASE_URL + 'favicon.svg'],
  ['docs/hero-demo-en.gif', demoEn],
  ['docs/hero-demo-zh.gif', demoZh],
  ['docs/supporters/support-thoughtdag.svg', supporter],
]);

export default memo(function ProjectReadme() {
  const t = useT();
  const heading = useId();
  const uiLanguage = useI18n(state => state.lang);
  const [selected, setSelected] = useState<Lang>();
  const language = selected ?? uiLanguage;

  return <section className="settings-field-section" data-project-readme>
    <div className="settings-api-heading">
      <h4 className="text-title font-semibold" id={heading}>{t('settingsCanvas.projectReadme')}</h4>
      <div className="connection-segments text-control" role="group" aria-label={t('settingsCanvas.readmeLanguage')}>
        {(['zh', 'en'] as const).map(lang =>
          <button type="button" key={lang} lang={lang} data-readme-language={lang}
            aria-pressed={lang === language} onClick={() => setSelected(lang)}>
            {lang === 'zh' ? '中文' : 'English'}
          </button>)}
      </div>
    </div>
    <article key={language} lang={language} aria-labelledby={heading} tabIndex={0} data-cursor="text" className="project-readme-body">
      <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeRaw, rehypeSanitize]} components={{
        img({ src, alt }) {
          const local = typeof src === 'string' && images.get(src);
          if (!local) return alt === 'License' ? 'MIT License' : alt;
          return <img src={local} alt={alt ?? ''} loading="lazy" />;
        },
        a({ href, children }) {
          if (!href) return children;
          if (href === './README.md' || href === './README_ZH.md') {
            return <button type="button" onClick={() => setSelected(href === './README.md' ? 'en' : 'zh')}>
              {children}
            </button>;
          }
          if (href.startsWith('#')) {
            return <a href={href} onClick={event => {
              event.preventDefault();
              const reader = event.currentTarget.closest('article');
              const slug = decodeURIComponent(href.slice(1));
              const target = Array.from(reader?.querySelectorAll<HTMLElement>('h2, h3') ?? [])
                .find(item => item.textContent.trim().toLowerCase().replaceAll(' ', '-') === slug);
              if (reader && target) reader.scrollTop = target.offsetTop;
            }}>{children}</a>;
          }
          return <a href={new URL(href, repository).href} target="_blank" rel="noopener noreferrer">{children}</a>;
        },
      }}>{documents[language]}</Markdown>
    </article>
  </section>;
});
