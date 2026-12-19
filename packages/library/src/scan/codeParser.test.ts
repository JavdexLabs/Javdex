import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { parseCode } from './codeParser'
import { DEFAULT_UNCENSORED_PREFIXES, uncensoredPrefixesSchema } from '@shared/editionRecognition'
import { editionForFile, editionForLink, originalForCode } from './playbackClassification'

describe('parseCode', () => {
  it('parses standard codes', () => {
    assert.equal(parseCode('IPX-535'), 'IPX-535')
    assert.equal(parseCode('MUKD-501'), 'MUKD-501')
    assert.equal(parseCode('T28-581'), 'T28-581')
    assert.equal(parseCode('ipx-535 Sakura'), 'IPX-535')
  })

  it('parses 規格品番 ADV-R and ADV-SR', () => {
    assert.equal(parseCode('ADV-R0484'), 'ADV-R0484')
    assert.equal(parseCode('ADV-SR0196'), 'ADV-SR0196')
    assert.equal(parseCode('ADV-368'), 'ADV-368')
    assert.equal(parseCode('ADVVSR-486'), 'ADVVSR-486')
  })

  it('normalizes FC2 identifiers without assigning either playback label', () => {
    for (const file of ['FC2-PPV-1234567', 'fc2ppv1234567-UC', 'FC2_PPV_1234567-C', 'FC2-1234567-破解', 'fc21234567']) {
      assert.equal(parseCode(file), 'FC2-1234567', file)
      assert.equal(originalForCode(file), null, file)
      const original = originalForCode(parseCode(file)!)
      assert.equal(original, null)
      assert.equal(editionForFile(original, file), null)
      assert.equal(editionForLink(original, 'direct', 'https://example.test/file-UC.mp4', '破解'), null)
    }
  })

  it('parses DMM h_ prefix', () => {
    assert.equal(parseCode('h_1472smkcx003'), 'H_1472SMKCX003')
  })

  it('parses date-based uncensored ids', () => {
    assert.equal(parseCode('020326_001-1PON'), '020326_001-1PON')
  })

  it('keeps studio identity in both prefix and suffix forms, including common HD and disc names', () => {
    for (const [file, expected] of [
      ['1pondo_010117_001', '010117_001-1PON'],
      ['site.com@1pon-010117-001-CD1', '010117_001-1PON'],
      ['carib-010117-001', '010117_001-CARIB'],
      ['caribpr 010117_001', '010117_001-CARIBPR'],
      ['10musume-022924_01', '022924_01-10MU'],
      ['10mu-112426_01', '112426_01-10MU'],
      ['112426_100-PACOPACOMAMA', '112426_100-PACO'],
      ['muramura 112126_1276', '112126_1276-MURAMURA'],
      ['heyzo_hd_0001_UC', 'HEYZO-0001'],
      ['Tokyo-Hot n1234', 'TOKYO-HOT-N1234'],
      ['tokyo_hot-cz001', 'TOKYO-HOT-CZ001'],
      ['SMD-123', 'SMD-123'],
      ['cwpbd_123', 'CWPBD-123']
    ]) {
      assert.equal(parseCode(file), expected, file)
      assert.equal(parseCode(expected), expected)
      assert.equal(originalForCode(file), 'uncensored')
      assert.equal(originalForCode(expected), 'uncensored')
    }
  })

  it('does not guess a studio for a bare date, conflicting labels, invalid dates or incomplete tokens', () => {
    for (const file of ['010117_001', 'N1234', 'carib-022905-800', '1pondo_981410_907',
      '1PON-010117-001-CARIB', '1pondo_010117_01', '10mu-010117_001']) {
      assert.equal(parseCode(file), null, file)
    }
    for (const code of ['XYZ-999', 'SSIS-123-uncensored', 'XHEYZO-1234', 'SMDX-123', 'CWP-123A', '010117_001']) {
      assert.equal(originalForCode(code), 'censored', code)
    }
    assert.equal(originalForCode(''), null)
  })

  it('extracts code after @ in filename', () => {
    assert.equal(parseCode('site.com@ADV-R0484'), 'ADV-R0484')
  })

  it('separates the library allowlist from code extraction and validates complete studio IDs', () => {
    const prefixes = uncensoredPrefixesSchema.parse([' abc ', 't28', 'caribbeancom', 'tokyohot', 'uc'])
    assert.deepEqual(prefixes, ['ABC', 'T28', 'CARIB', 'TOKYO-HOT', 'UC'])
    for (const code of ['ABC-123', 'abc_123', 'ABC-R123', 'ABC-123-U', 'T28-123', 'UC-123',
      '010117_001-CARIB', 'caribbeancom_010117_001', 'Tokyo-Hot n1234']) {
      assert.equal(originalForCode(code, { enabled: true, prefixes }), 'uncensored', code)
      assert.equal(originalForCode(code, { enabled: true, prefixes: [] }), 'censored', code)
      assert.equal(originalForCode(code, { enabled: false, prefixes }), null, code)
    }
    for (const code of ['ABCD-123', 'XABC-123', 'ABC', 'ABC-XYZ', 'XYZ-123-UC', 'XYZ-123-ABC',
      'carib-022905-800', '010117_001-CARIBPR', 'HEYZO-1234']) {
      assert.equal(originalForCode(code, { enabled: true, prefixes }), 'censored', code)
      assert.equal(originalForCode(code, { enabled: false, prefixes }), null, code)
    }
    assert.equal(parseCode('heyzo_hd_1234'), 'HEYZO-1234')
    assert.equal(parseCode('1pondo_010117_001'), '010117_001-1PON')
    assert.equal(originalForCode('FC2-1234567', { enabled: true, prefixes: ['FC2'] }), null)
    assert.deepEqual(uncensoredPrefixesSchema.parse(DEFAULT_UNCENSORED_PREFIXES), DEFAULT_UNCENSORED_PREFIXES)
    for (const values of [['abc', 'ABC'], ['1pondo', '1pon'], ['tokyo-hot', 'TOKYOHOT'], ['FC2'], ['fc2-ppv'],
      [''], ['123'], ['ABC-123'], ['ABC.*'], ['AAA BBB'], ['A'.repeat(33)], Array.from({ length: 129 }, (_, i) => 'AB' + i)]) {
      assert.equal(uncensoredPrefixesSchema.safeParse(values).success, false, String(values))
    }
  })

  it('returns null for noise-only names', () => {
    assert.equal(parseCode('random_movie'), null)
    assert.equal(parseCode('12345'), null)
  })

  it('rejects no-hyphen and short-prefix patterns', () => {
    assert.equal(parseCode('DFE052'), null)
    assert.equal(parseCode('ORECO183'), null)
    assert.equal(parseCode('N1234'), null)
  })
})

describe('playback edition defaults', () => {
  it('keeps custom markers independent of the code, extension, directories and URL parameters', () => {
    const rules = {
      enabled: true, unmatched: 'unmarked' as const, decensoredTags: ['DU'], leakedTags: ['ABC', '123', 'MP4', 'STRM', 'LX']
    }
    for (const name of ['ABC-123.mp4', '/LX/[ABC-123].strm', 'ABC-123-DUB.mp4', 'ABC-123-UC.mp4']) {
      assert.equal(editionForFile('censored', name, rules), null)
    }
    assert.equal(editionForFile('censored', 'ABC-123-du.MP4', rules), 'decensored')
    assert.equal(editionForLink('censored', 'direct', 'https://host/LX/a.mp4?tag=LX', 'ABC-123.du', rules), 'decensored')
    assert.equal(editionForLink('censored', 'direct', 'https://host/a-LX.mp4', 'ABC-123.du', rules), 'leaked')
    assert.equal(editionForLink('censored', 'direct', 'https://host/a-LX.mp4', 'ABC-123.du', { ...rules, enabled: false }), null)
  })

  it('recognizes only complete version tokens and gives original release status priority', () => {
    for (const tag of ['-U', '_u', '-UC', '_Uc', '-C-U', '-U-C', '-UMR', '-ltx', '-hack', '-CRACKED',
      '-uncensored', '-破解', '-破解无码', '-AI去码', '【破解】', '[UC]']) {
      const file = 'ABC-123' + tag + '-CD2-1080p.strm'
      assert.equal(editionForFile('censored', file), 'decensored', tag)
      assert.equal(editionForFile('uncensored', file), 'original', tag)
      assert.equal(editionForFile(null, file), null)
    }
    for (const tag of ['', '-UHD', '-C', '-CH', '-中字', '-未流出', '-leakage', '-无码', '-hackers', '-UC2', 'UC']) {
      assert.equal(editionForFile('censored', 'C:\\UC\\-U/ABC-123' + tag + '.mp4'), 'original', tag)
    }
    assert.equal(editionForFile('censored', 'UC-123-C.mp4'), 'original')
    assert.equal(editionForFile('censored', 'LEAK-123-C.mp4'), 'original')
  })

  it('recognizes leaked editions before generic uncensored hints without changing release or identity', () => {
    for (const tag of ['-流出', '【流出】', '-流出版', '-流出无码', '[流出無碼]', '-leak', '_LEAKED', '-UC-LeAk', '-流出-U']) {
      const stem = 'ABC-123' + tag + '-CD1-1080p'
      assert.equal(parseCode(stem), 'ABC-123', tag)
      assert.equal(editionForFile('censored', stem + '.strm'), 'leaked', tag)
      assert.equal(editionForFile('uncensored', stem + '.mp4'), 'original')
      assert.equal(editionForFile(null, stem + '.mp4'), null)
    }
    assert.equal(editionForFile('censored', '/流出/LEAK/ABC-123.mp4'), 'original')
  })

  it('uses a direct link filename or display name without looking at folders or URL parameters', () => {
    assert.equal(editionForLink('censored', 'direct', 'https://u.test/UC/a.mp4?token=-U#-hack', null), 'original')
    assert.equal(editionForLink('censored', 'direct', 'https://host/a-%55C.mp4', null), 'decensored')
    assert.equal(editionForLink('censored', 'direct', 'https://host/%x.mp4', null), 'original')
    assert.equal(editionForLink('censored', 'magnet', 'magnet:?xt=abc', 'ABC-123-UC'), 'decensored')
    assert.equal(editionForLink('censored', 'direct', 'https://host/LEAK/movie.mp4?tag=-流出', null), 'original')
    assert.equal(editionForLink('censored', 'direct', 'https://host/a-%E6%B5%81%E5%87%BA.mp4', 'a-UC'), 'leaked')
    assert.equal(editionForLink('censored', 'direct', 'https://host/a-UC.mp4', 'a-leaked'), 'leaked')
    assert.equal(editionForLink('censored', 'magnet', 'magnet:?xt=abc', 'ABC-123-流出'), 'leaked')
  })
})
