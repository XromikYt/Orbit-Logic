"""Сжатие и проверка актуальности публичных ответов Flask."""
import gzip

import pytest

import app as orbit


@pytest.fixture
def client():
    return orbit.app.test_client()


GZIP = {'Accept-Encoding': 'gzip, deflate, br'}


@pytest.mark.parametrize('url', [
    '/', '/index.html', '/style.css', '/app.js', '/globe3d.js',
    '/modules', '/api/catalog', '/launchers',
])
def test_gzip_and_revalidation(client, url):
    with client.get(url) as plain, client.get(url, headers=GZIP) as packed:
        assert plain.status_code == packed.status_code == 200
        assert plain.content_encoding is None
        assert packed.content_encoding == 'gzip'
        assert packed.mimetype == plain.mimetype
        assert gzip.decompress(packed.data) == plain.data
        assert len(packed.data) == packed.content_length < len(plain.data)

        for response, headers in [(plain, {}), (packed, GZIP)]:
            assert 'Accept-Encoding' in response.vary
            assert response.cache_control.no_cache
            tag = response.headers['ETag']
            with client.get(url, headers={**headers, 'If-None-Match': tag}) as cached:
                assert cached.status_code == 304 and not cached.data
                assert cached.headers['ETag'] == tag
                assert 'Accept-Encoding' in cached.vary

        with client.head(url, headers=GZIP) as head:
            assert not head.data and head.content_length == packed.content_length
            assert head.headers['ETag'] == packed.headers['ETag']


@pytest.mark.parametrize('encoding', ['identity', 'br', 'gzip;q=0, *;q=1', 'identity, gzip;q=0.1'])
def test_uncompressed(client, encoding):
    with client.get('/modules', headers={'Accept-Encoding': encoding}) as r:
        assert r.content_encoding is None and r.get_json()['modules']


def test_changed_catalog(client, monkeypatch):
    # Изменившиеся данные должны заменить даже недавно сохранённую копию.
    old = client.get('/modules', headers=GZIP)
    monkeypatch.setitem(orbit._catalog_doc, 'version', 'test-version')
    result = client.get('/modules', headers={**GZIP, 'If-None-Match': old.headers['ETag']})
    assert result.status_code == 200 and result.headers['ETag'] != old.headers['ETag']
    assert b'test-version' in gzip.decompress(result.data)


def test_small_and_binary_resources(client):
    count = client.get('/modules/count', headers=GZIP)
    assert count.content_encoding is None
    assert client.get('/modules/count', headers={'If-None-Match': count.headers['ETag']}).status_code == 304
    for url in ['/img/earth/earth_4096.jpg', '/img/earth/earth_5400.jpg']:
        with client.get(url, headers=GZIP) as image:
            assert image.status_code == 200 and image.content_encoding is None
            assert image.mimetype == 'image/jpeg' and image.headers['ETag']
    with client.get('/app.js', headers={**GZIP, 'Range': 'bytes=0-31'}) as part:
        assert part.status_code == 206 and len(part.data) == 32
        assert part.content_encoding is None


def test_private_and_error_responses(client):
    for response in (client.get('/health', headers=GZIP),
                     client.get('/missing.js', headers=GZIP),
                     client.post('/calculate', json={}, headers=GZIP)):
        assert response.content_encoding is None
        assert 'ETag' not in response.headers
