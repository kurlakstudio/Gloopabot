import { fireEvent, render, screen } from '@testing-library/react';
import { UiIcon, uiSrc } from './UiIcon';

// Этап E: значок из набора интерфейса; нет файла — эмодзи, и второй раз адрес не просится.
describe('UiIcon', () => {
  test('картинка /ui/<группа>/<ключ>.png; ошибка загрузки — эмодзи; повтор — сразу эмодзи', () => {
    expect(uiSrc('menu', 'build')).toBe('/ui/menu/build.png');
    const { container, unmount } = render(<UiIcon group="menu" name="nope" emoji="🏗" size={30} />);
    const img = container.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('/ui/menu/nope.png');
    fireEvent.error(img);
    expect(screen.getByText('🏗')).toBeInTheDocument();
    unmount();
    render(<UiIcon group="menu" name="nope" emoji="🛠" />);
    expect(screen.getByText('🛠')).toBeInTheDocument();
  });
});
