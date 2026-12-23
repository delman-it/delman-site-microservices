import { describe, expect, it } from 'vitest';
import { isSameWork, pickRecording } from '../../src/utils/trackMatch';

const track = (title: string, artistName: string, durationMs = 200000) => ({
  title,
  artistName,
  durationMs,
});

describe('isSameWork', () => {
  it.each([
    ['Bohemian Rhapsody - Remastered 2011', 'Queen', 'Bohemian Rhapsody', 'Queen'],
    ['Déjà Vu', 'Beyoncé, JAY-Z', 'Deja Vu (feat. JAY-Z)', 'Beyoncé'],
    ['Song', 'A & B', 'Song', 'B, A'],
    ['Song (with B)', 'A', 'Song', 'A feat. B'],
    ["Don't Stop", 'A', 'Don’t Stop', 'A'],
  ])('matches %s by %s with %s by %s', (title, artist, otherTitle, otherArtist) => {
    expect(isSameWork(track(title, artist), track(otherTitle, otherArtist))).toBe(true);
  });

  it.each([
    ['Shape of You', 'Ed Sheeran', 'Shape of You (Acoustic)', 'Ed Sheeran'],
    ['Shape of You', 'Ed Sheeran', 'Shape of You (NOTD Remix)', 'Ed Sheeran'],
    ['Shape of You', 'Ed Sheeran', 'Shape of You', 'Boyce Avenue'],
    ['bad guy', 'Billie Eilish', 'bad guy', 'Billie Eilish & Justin Bieber'],
    ['Song', 'A', 'Song - Live', 'A'],
    ['!!!', 'A', '???', 'A'],
  ])('does not match %s by %s with %s by %s', (title, artist, otherTitle, otherArtist) => {
    expect(isSameWork(track(title, artist), track(otherTitle, otherArtist))).toBe(false);
  });
});

describe('pickRecording', () => {
  it('takes the closest length and rejects anything more than 3 seconds away', () => {
    const wanted = track('Song', 'A', 200000);
    const near = track('Song', 'A', 200500);
    expect(pickRecording(wanted, [track('Song', 'A', 202000), near])).toBe(near);
    expect(pickRecording(wanted, [track('Song', 'A', 203001)])).toBeNull();
    expect(pickRecording({ title: 'Song', artistName: 'A' }, [near])).toBeNull();
  });
});
