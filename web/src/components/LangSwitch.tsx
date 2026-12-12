import { useLocale } from '../lib/locale';
import { LANGUAGES } from '../lib/i18n';

export function LangSwitch() {
  const { lang, setLang } = useLocale();
  return (
    <div className="lang" role="group" aria-label="Language">
      {LANGUAGES.map((l) => (
        <button key={l} type="button" className={l === lang ? 'on' : ''} onClick={() => setLang(l)}>{l.toUpperCase()}</button>
      ))}
    </div>
  );
}
