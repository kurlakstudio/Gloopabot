-- Характер — от рождения, сменить нельзя (GDD §3.5.7): всем уже живущим слаймам — случайный из восьми.
-- random() вычисляется для каждой строки. last_active_at (users) не трогаем.
UPDATE slimes
   SET temperament = (ARRAY['glutton', 'sleepy', 'hamster', 'fisher', 'brawler', 'tourist', 'inventor', 'minstrel'])[1 + floor(random() * 8)::int];
