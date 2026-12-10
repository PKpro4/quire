#!/usr/bin/env python3
"""Writes testbooks/footnotes.epub: a tiny book with the two common kinds of
footnote markup (EPUB 3 noteref/footnote, and Gutenberg-style [1] links to a
notes section kept out of the reading order), for the self-test."""
import zipfile, pathlib

out = pathlib.Path(__file__).resolve().parent.parent / 'testbooks' / 'footnotes.epub'
out.parent.mkdir(exist_ok=True)
para = 'The quick brown fox jumps over the lazy dog while the reader turns the page. ' * 6
chapter = f'''<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
<head><title>One</title></head><body>
<h1>Chapter One</h1>
<p>{para}It began with a note<a epub:type="noteref" href="#fn1" id="r1">1</a> and ended with another<a href="notes.xhtml#n2" id="r2" class="fnanchor">[2]</a>. {para}</p>
<aside epub:type="footnote" id="fn1"><p>The first note, kept in the chapter.</p></aside>
</body></html>'''
notes = '''<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en"><head><title>Notes</title></head><body>
<div class="footnote"><p><a id="n2" href="ch1.xhtml#r2">[2]</a> The second note, from the notes at the back.</p></div>
</body></html>'''
nav = '''<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head>
<body><nav epub:type="toc"><ol><li><a href="ch1.xhtml">Chapter One</a></li></ol></nav></body></html>'''
opf = '''<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">quire-footnotes</dc:identifier>
<dc:title>Footnotes</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
<item id="notes" href="notes.xhtml" media-type="application/xhtml+xml"/></manifest>
<spine><itemref idref="ch1"/><itemref idref="notes" linear="no"/></spine></package>'''
container = '''<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'''
with zipfile.ZipFile(out, 'w') as z:
    z.writestr(zipfile.ZipInfo('mimetype'), 'application/epub+zip', compress_type=zipfile.ZIP_STORED)
    z.writestr('META-INF/container.xml', container)
    z.writestr('OEBPS/content.opf', opf)
    z.writestr('OEBPS/nav.xhtml', nav)
    z.writestr('OEBPS/ch1.xhtml', chapter)
    z.writestr('OEBPS/notes.xhtml', notes)
print(out)
