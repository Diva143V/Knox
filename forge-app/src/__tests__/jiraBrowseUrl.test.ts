import { describe, expect, it } from 'vitest';
import { browseUrlForIssue } from '../domain/jiraBrowseUrl';

describe('browseUrlForIssue', () => {
  it('derives absolute browse URL from issue self link', () => {
    expect(
      browseUrlForIssue('KNOX-42', {
        self: 'https://acme.atlassian.net/rest/api/3/issue/10042',
      }),
    ).toBe('https://acme.atlassian.net/browse/KNOX-42');
  });

  it('uses siteBaseUrl when self is unavailable', () => {
    expect(
      browseUrlForIssue('KNOX-7', { siteBaseUrl: 'https://demo.atlassian.net/' }),
    ).toBe('https://demo.atlassian.net/browse/KNOX-7');
  });

  it('falls back to relative browse path', () => {
    expect(browseUrlForIssue('KNOX-1')).toBe('/browse/KNOX-1');
  });
});