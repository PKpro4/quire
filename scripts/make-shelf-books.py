#!/usr/bin/env python3
"""Test library for the shelf: out/shelfbooks/ with ~40 small EPUBs (classic
titles; some with a cover picture, some without) and a Calibre library
(metadata.db + cover.jpg) in out/shelfbooks/Calibre Library/.
Usage: python3 scripts/make-shelf-books.py [count]"""
import pathlib, random, sqlite3, sys, zipfile
from PIL import Image, ImageDraw, ImageFont

root = pathlib.Path(__file__).resolve().parent.parent
out = root / 'out' / 'shelfbooks'
import shutil
shutil.rmtree(out, ignore_errors=True)  # start clean: stale books would confuse the checks
out.mkdir(parents=True, exist_ok=True)
random.seed(7)
TITLES = [
    ('Middlemarch', 'George Eliot'), ('Moby-Dick', 'Herman Melville'), ('Bleak House', 'Charles Dickens'),
    ('Great Expectations', 'Charles Dickens'), ('Jane Eyre', 'Charlotte Brontë'), ('Wuthering Heights', 'Emily Brontë'),
    ('Emma', 'Jane Austen'), ('Persuasion', 'Jane Austen'), ('Sense and Sensibility', 'Jane Austen'),
    ('The Odyssey', 'Homer'), ('War and Peace', 'Leo Tolstoy'), ('Anna Karenina', 'Leo Tolstoy'),
    ('Crime and Punishment', 'Fyodor Dostoevsky'), ('The Brothers Karamazov', 'Fyodor Dostoevsky'),
    ('Madame Bovary', 'Gustave Flaubert'), ('Don Quixote', 'Miguel de Cervantes'), ('Ulysses', 'James Joyce'),
    ('Dubliners', 'James Joyce'), ('Frankenstein', 'Mary Shelley'), ('Dracula', 'Bram Stoker'),
    ('The Picture of Dorian Gray', 'Oscar Wilde'), ('Heart of Darkness', 'Joseph Conrad'), ('Lord Jim', 'Joseph Conrad'),
    ('The Count of Monte Cristo', 'Alexandre Dumas'), ('Les Misérables', 'Victor Hugo'), ('Walden', 'Henry David Thoreau'),
    ('Leaves of Grass', 'Walt Whitman'), ('The Scarlet Letter', 'Nathaniel Hawthorne'), ('Little Women', 'Louisa May Alcott'),
    ('Treasure Island', 'Robert Louis Stevenson'), ('Kidnapped', 'Robert Louis Stevenson'), ('The Time Machine', 'H. G. Wells'),
    ('The War of the Worlds', 'H. G. Wells'), ('A Room with a View', 'E. M. Forster'), ('Howards End', 'E. M. Forster'),
    ('The Age of Innocence', 'Edith Wharton'), ('Tess of the d’Urbervilles', 'Thomas Hardy'), ('Far from the Madding Crowd', 'Thomas Hardy'),
    ('The Mill on the Floss', 'George Eliot'), ('Vanity Fair', 'William Makepeace Thackeray'), ('Tristram Shandy', 'Laurence Sterne'),
    ('Gulliver’s Travels', 'Jonathan Swift'), ('Robinson Crusoe', 'Daniel Defoe'), ('The Moonstone', 'Wilkie Collins'),
]
count = int(sys.argv[1]) if len(sys.argv) > 1 else 40

def font(size):
    for f in ['/usr/share/fonts/TTF/ttf-google-fonts-typewolf/Alegreya[wght].ttf', '/usr/share/fonts/noto/NotoSerif-Regular.ttf']:
        try:
            return ImageFont.truetype(f, size)
        except OSError:
            pass
    return ImageFont.load_default()

def cover(title, author):
    w, h = 400, random.choice([600, 620, 640, 560])
    bg = tuple(random.randint(20, 200) for _ in range(3))
    im = Image.new('RGB', (w, h), bg)
    d = ImageDraw.Draw(im)
    d.rectangle([20, 20, w - 20, h - 20], outline=(240, 230, 210), width=3)
    d.multiline_text((w / 2, h * 0.35), title.replace(' ', '\n', 2), font=font(40), fill=(250, 245, 235), anchor='mm', align='center')
    d.text((w / 2, h * 0.8), author, font=font(24), fill=(250, 245, 235), anchor='mm')
    import io
    b = io.BytesIO()
    im.save(b, 'JPEG', quality=85)
    return b.getvalue()

def epub(path, title, author, pages, with_cover):
    body = ''.join(f'<p>{"Lorem ipsum dolor sit amet, consectetur adipiscing elit. " * 12}</p>' for _ in range(pages))
    items = '<item id="c" href="c.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
    meta = ''
    if with_cover:
        items += '<item id="cover" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/>'
        meta = '<meta name="cover" content="cover"/>'
    opf = f'''<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">{abs(hash(title))}</dc:identifier><dc:title>{title}</dc:title>
<dc:creator>{author}</dc:creator><dc:language>en</dc:language>{meta}</metadata><manifest>{items}</manifest><spine><itemref idref="c"/></spine></package>'''
    with zipfile.ZipFile(path, 'w') as z:
        z.writestr(zipfile.ZipInfo('mimetype'), 'application/epub+zip')
        z.writestr('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        z.writestr('OEBPS/content.opf', opf)
        z.writestr('OEBPS/nav.xhtml', '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="c.xhtml">Start</a></li></ol></nav></body></html>')
        z.writestr('OEBPS/c.xhtml', f'<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>{title}</title></head><body><h1>{title}</h1>{body}</body></html>')
        if with_cover:
            z.writestr('OEBPS/cover.jpg', cover(title, author))

books = [TITLES[i % len(TITLES)] for i in range(count)]
for i, (t, a) in enumerate(books[:-3]):
    epub(out / f'{t.lower().replace(" ", "-")}-{i}.epub', t, a, random.randint(3, 60), i % 3 == 0)

# a Calibre library holding the last three
lib = out / 'Calibre Library'
lib.mkdir(exist_ok=True)
dbp = lib / 'metadata.db'
if dbp.exists():
    dbp.unlink()
db = sqlite3.connect(dbp)
db.executescript('''CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT, path TEXT, has_cover BOOL);
CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE books_authors_link (book INTEGER, author INTEGER);
CREATE TABLE data (id INTEGER PRIMARY KEY, book INTEGER, format TEXT, name TEXT);''')
for k, (t, a) in enumerate(books[-3:], 1):
    d = lib / a / f'{t} ({k})'
    d.mkdir(parents=True, exist_ok=True)
    name = f'{t} - {a}'
    epub(d / f'{name}.epub', t + ' (Calibre)', a, 20, False)
    (d / 'cover.jpg').write_bytes(cover(t + ' (Calibre)', a))
    db.execute('INSERT INTO books VALUES (?, ?, ?, 1)', (k, t + ' (Calibre)', f'{a}/{t} ({k})'))
    db.execute('INSERT OR IGNORE INTO authors VALUES (?, ?)', (k, a))
    db.execute('INSERT INTO books_authors_link VALUES (?, ?)', (k, k))
    db.execute('INSERT INTO data (book, format, name) VALUES (?, ?, ?)', (k, 'EPUB', name))
db.commit()
print(out)
