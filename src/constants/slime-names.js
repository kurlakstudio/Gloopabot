'use strict';

// Стартовые имена слаймов: «прилагательное + существительное + 4 цифры».
// По 100 прилагательных и 100 существительных на язык — 10 000 сочетаний × 9 000 номеров.
// Русские существительные — мужского рода (слайм — «он»), прилагательные — в мужском роде.

const SLIME_NAME_PARTS = Object.freeze({
  ru: {
    adjectives: [
      'Липкий', 'Булькающий', 'Сонный', 'Шустрый', 'Круглый', 'Весёлый', 'Мягкий', 'Блестящий', 'Ленивый', 'Храбрый',
      'Скользкий', 'Тягучий', 'Прыгучий', 'Пухлый', 'Звонкий', 'Хитрый', 'Добрый', 'Смелый', 'Тихий', 'Громкий',
      'Задорный', 'Пёстрый', 'Зелёный', 'Синий', 'Розовый', 'Жёлтый', 'Лиловый', 'Янтарный', 'Мятный', 'Медовый',
      'Ягодный', 'Грибной', 'Лесной', 'Луговой', 'Речной', 'Болотный', 'Каменный', 'Росистый', 'Туманный', 'Солнечный',
      'Лунный', 'Звёздный', 'Ветреный', 'Дождливый', 'Снежный', 'Тёплый', 'Прохладный', 'Сладкий', 'Кислый', 'Пряный',
      'Хрустящий', 'Пушистый', 'Гладкий', 'Упругий', 'Прозрачный', 'Мутный', 'Сияющий', 'Мерцающий', 'Дрожащий', 'Сытый',
      'Голодный', 'Любопытный', 'Задумчивый', 'Мечтательный', 'Отважный', 'Неуклюжий', 'Ловкий', 'Быстрый', 'Медленный', 'Важный',
      'Скромный', 'Гордый', 'Озорной', 'Чудной', 'Странный', 'Мудрый', 'Юный', 'Старый', 'Малый', 'Большой',
      'Крошечный', 'Огромный', 'Пузатый', 'Сонливый', 'Бодрый', 'Резвый', 'Шальной', 'Удалой', 'Лихой', 'Тёмный',
      'Светлый', 'Золотой', 'Серебряный', 'Медный', 'Оловянный', 'Бронзовый', 'Хрустальный', 'Кремовый', 'Мраморный', 'Ржаной'
    ],
    nouns: [
      'Буль', 'Шлёп', 'Плюх', 'Кап', 'Бульк', 'Пузырь', 'Студень', 'Комок', 'Желейчик', 'Слизень',
      'Кисель', 'Мармелад', 'Пудинг', 'Желток', 'Шарик', 'Клубок', 'Пончик', 'Пирожок', 'Колобок', 'Бублик',
      'Сухарик', 'Леденец', 'Мусс', 'Крем', 'Джем', 'Сироп', 'Мёд', 'Творожок', 'Сырок', 'Блин',
      'Хлюп', 'Чмок', 'Бряк', 'Тюк', 'Шмяк', 'Плюм', 'Бултых', 'Бух', 'Ляп', 'Пупс',
      'Пушок', 'Комочек', 'Мякиш', 'Холодец', 'Морс', 'Компот', 'Квас', 'Кефир', 'Йогурт', 'Пломбир',
      'Зефир', 'Щербет', 'Нектар', 'Бальзам', 'Лимон', 'Апельсин', 'Мандарин', 'Огурец', 'Кабачок', 'Горошек',
      'Боб', 'Орех', 'Жёлудь', 'Каштан', 'Грибок', 'Лишайник', 'Мох', 'Камушек', 'Валун', 'Голыш',
      'Кругляш', 'Толстяк', 'Малыш', 'Карапуз', 'Бутуз', 'Пузан', 'Бочонок', 'Пузырёк', 'Шмель', 'Жук',
      'Слизнюк', 'Головастик', 'Пескарь', 'Карась', 'Ёрш', 'Окунь', 'Лещ', 'Сом', 'Налим', 'Пельмень',
      'Вареник', 'Кекс', 'Рулет', 'Торт', 'Пряник', 'Батон', 'Каравай', 'Калач', 'Крендель', 'Сырник'
    ]
  },
  en: {
    adjectives: [
      'Sticky', 'Bubbly', 'Sleepy', 'Speedy', 'Round', 'Merry', 'Squishy', 'Shiny', 'Lazy', 'Brave',
      'Slippery', 'Gooey', 'Bouncy', 'Chubby', 'Jolly', 'Sly', 'Kind', 'Bold', 'Quiet', 'Loud',
      'Perky', 'Dappled', 'Green', 'Blue', 'Pink', 'Yellow', 'Lilac', 'Amber', 'Minty', 'Honey',
      'Berry', 'Mossy', 'Woodsy', 'Meadow', 'River', 'Swampy', 'Stony', 'Dewy', 'Misty', 'Sunny',
      'Lunar', 'Starry', 'Windy', 'Rainy', 'Snowy', 'Warm', 'Cool', 'Sweet', 'Sour', 'Spicy',
      'Crunchy', 'Fluffy', 'Smooth', 'Springy', 'Clear', 'Murky', 'Glowing', 'Twinkly', 'Wobbly', 'Jiggly',
      'Full', 'Hungry', 'Curious', 'Dreamy', 'Wistful', 'Daring', 'Clumsy', 'Nimble', 'Swift', 'Slow',
      'Grand', 'Humble', 'Proud', 'Cheeky', 'Odd', 'Quirky', 'Wise', 'Young', 'Old', 'Tiny',
      'Little', 'Big', 'Huge', 'Plump', 'Drowsy', 'Peppy', 'Frisky', 'Wild', 'Dashing', 'Lucky',
      'Dark', 'Bright', 'Golden', 'Silver', 'Copper', 'Tin', 'Bronze', 'Crystal', 'Creamy', 'Marble'
    ],
    nouns: [
      'Bloop', 'Splat', 'Plop', 'Drip', 'Glorp', 'Bubble', 'Jelly', 'Blob', 'Wobble', 'Goo',
      'Custard', 'Pudding', 'Gumdrop', 'Pebble', 'Button', 'Muffin', 'Dumpling', 'Bun', 'Bagel', 'Biscuit',
      'Toffee', 'Mousse', 'Cream', 'Jam', 'Syrup', 'Cheddar', 'Pancake', 'Waffle', 'Squish', 'Smooch',
      'Clunk', 'Thud', 'Splash', 'Plum', 'Gulp', 'Boom', 'Splodge', 'Puddle', 'Puff', 'Fluff',
      'Nugget', 'Lump', 'Crumb', 'Morsel', 'Jellybean', 'Sorbet', 'Nectar', 'Lemon', 'Orange', 'Tangerine',
      'Banana', 'Pickle', 'Squash', 'Pea', 'Bean', 'Acorn', 'Chestnut', 'Mushroom', 'Lichen', 'Moss',
      'Rock', 'Boulder', 'Cobble', 'Chunk', 'Tubby', 'Tot', 'Bub', 'Barrel', 'Bubbler', 'Bumble',
      'Beetle', 'Slug', 'Tadpole', 'Minnow', 'Carp', 'Perch', 'Bream', 'Catfish', 'Eel', 'Noodle',
      'Ravioli', 'Strudel', 'Cupcake', 'Roll', 'Tart', 'Cookie', 'Loaf', 'Pretzel', 'Scone', 'Crumpet',
      'Gnocchi', 'Trifle', 'Fudge', 'Caramel', 'Sprout', 'Turnip', 'Radish', 'Marshmallow', 'Pumpkin', 'Dimple'
    ]
  }
});

const NAME_NUMBER = Object.freeze({ min: 1000, max: 9999 });

module.exports = { SLIME_NAME_PARTS, NAME_NUMBER };
