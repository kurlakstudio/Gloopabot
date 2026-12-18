import { fireEvent, render, screen } from '@testing-library/react';
import { TutorialVoice, tutorialWindow, type Tutorial } from './TutorialVoice';

vi.mock('../lib/locale', () => ({ useLocale: () => ({ t: (k: string, p?: Record<string, unknown>) => (p ? `${k}:${JSON.stringify(p)}` : k), lang: 'ru', setLang: () => {}, ready: true }) }));

const steps = ['name', 'gather', 'eat', 'master', 'scenario', 'inspiration', 'afk', 'digest'];
const tu = (step: string, section: string | null, extra: Partial<Tutorial> = {}): Tutorial => ({
  step, n: steps.indexOf(step) + 1, total: steps.length, section, progress: null,
  steps: steps.map((key, i) => ({ key, done: i < steps.indexOf(step) })), ...extra
});
const slime = { id: 1, name: 'Пузырёк', emoji: '💧', state: 'alive', q: 0, r: 0, xy: { x: 0, y: 0 }, afk: false, autoplay: false, temperament: 'glutton', status: 'idle', activity: null } as never;

describe('путь новичка на сайте (этап F)', () => {
  test('шаг → окно: разделы бота, имя и вдохновение — окно слайма, сводка — без окна', () => {
    expect(tutorialWindow(tu('name', null))).toBe('slime');
    expect(tutorialWindow(tu('gather', 'work'))).toBe('work');
    expect(tutorialWindow(tu('eat', 'items'))).toBe('items');
    expect(tutorialWindow(tu('scenario', 'afk'))).toBe('afk');
    expect(tutorialWindow(tu('inspiration', 'inspiration'))).toBe('slime');
    expect(tutorialWindow(tu('digest', null))).toBeNull();
    expect(tutorialWindow(null)).toBeNull();
  });

  test('голос: шаг, прогресс, кнопка шага открывает окно, шаги и пропуск с подтверждением, сворачивание', () => {
    const onOpen = vi.fn();
    const act = vi.fn();
    const { container } = render(
      <TutorialVoice tutorial={tu('master', 'work', { progress: { n: 2, total: 5, skill: 'gathering' } })} slime={slime} actions={[]} act={act} busy={false} onOpen={onOpen} />
    );
    expect(container.querySelector('.tutorial')?.textContent).toContain('"n":4');
    expect(container.querySelector('.voice-progress')).not.toBeNull();
    expect(container.querySelector('img.ui-icon')?.getAttribute('src')).toBe('/ui/portrait/glutton.png');
    fireEvent.click(screen.getByText('tutorial.btn_master'));
    expect(onOpen).toHaveBeenCalledWith('work');
    fireEvent.click(screen.getByText('web.voice_steps'));
    expect(container.querySelectorAll('.voice-steps li')).toHaveLength(8);
    expect(container.querySelectorAll('.voice-steps li.muted')).toHaveLength(3);
    fireEvent.click(screen.getByText('tutorial.btn_skip'));
    fireEvent.click(screen.getByText('tutorial.btn_skip_yes'));
    expect(act).toHaveBeenCalledWith({ name: 'tutorial_skip' });
    fireEvent.click(screen.getByLabelText('web.voice_hide'));
    expect(container.querySelector('.hud-voice.collapsed')?.textContent).toContain('4/8');
  });

  test('шаг имени: «оставить имя» — действие, «дать имя» — окно слайма; на телефоне свёрнут', () => {
    const onOpen = vi.fn();
    const act = vi.fn();
    const keep = { name: 'tutorial_keep_name' as const };
    render(<TutorialVoice tutorial={tu('name', null)} slime={slime} actions={[keep]} act={act} busy={false} onOpen={onOpen} />);
    fireEvent.click(screen.getByText('web.voice_rename'));
    expect(onOpen).toHaveBeenCalledWith('slime');
    fireEvent.click(screen.getByText(/btn_keep_name|keep/i));
    expect(act).toHaveBeenCalledWith(keep);
    const { container } = render(<TutorialVoice tutorial={tu('digest', null)} slime={null} actions={[]} act={act} busy={false} onOpen={onOpen} collapsedDefault />);
    expect(container.querySelector('.hud-voice.collapsed')).not.toBeNull();
  });
});
