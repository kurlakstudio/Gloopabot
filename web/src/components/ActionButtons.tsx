import type { Action, ApiError } from '../lib/api';
import { actionErrorText, actionKey, actionLabel } from '../lib/actions';
import { useLocale } from '../lib/locale';

interface Props {
  actions: Action[];
  /** Какие действия показать (по умолчанию все). */
  only?: Action['name'][];
  onAct: (a: Action) => void;
  pendingKey?: string | null;
  error?: ApiError | null;
  /** Строка, когда действий нет (ключ локали); пусто — ничего не рисовать. */
  emptyKey?: string;
}

/**
 * Кнопки действий из read-модели (поле actions): подписи и тексты ошибок — ключи локали бота.
 * Пока одно действие в пути — все кнопки выключены; ошибка сервиса — строкой под кнопками.
 */
export function ActionButtons({ actions, only, onAct, pendingKey = null, error = null, emptyKey }: Props) {
  const { t } = useLocale();
  const shown = only ? actions.filter((a) => only.includes(a.name)) : actions;
  if (!shown.length && !error) return emptyKey ? <p className="muted">{t(emptyKey)}</p> : null;
  return (
    <div className="actions">
      <div className="action-grid">
        {shown.map((a) => {
          const key = actionKey(a);
          return (
            <button key={key} type="button" className={`btn action ${a.name === 'stop' ? 'danger' : ''}`} disabled={pendingKey != null}
              aria-busy={pendingKey === key} onClick={() => onAct(a)} data-action={key}>
              {actionLabel(t, a)}
            </button>
          );
        })}
      </div>
      {error && <p className="err" role="alert">{actionErrorText(t, error.code, error.details)}</p>}
    </div>
  );
}
