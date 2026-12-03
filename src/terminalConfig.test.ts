import { describe, expect, it } from 'vitest';
import { parseTerminalConfig, terminalNamespace } from './terminalConfig';

// Obviously fake values.
const DATA = {
  image: 'registry.example.test/terminal:1@sha256:0123',
  issuerURL: 'https://issuer.example.test',
  clientID: 'kubectl',
  redirectURL: 'https://headlamp.example.test/terminal-callback',
};

describe('parseTerminalConfig', () => {
  it('reads the four settings', () => {
    expect(parseTerminalConfig({ ...DATA, other: 'ignored' })).toEqual({
      config: DATA,
      problems: [],
    });
  });

  it('names missing or empty settings', () => {
    expect(parseTerminalConfig(undefined)).toEqual({
      config: null,
      problems: ['missing image', 'missing issuerURL', 'missing clientID', 'missing redirectURL'],
    });
    expect(parseTerminalConfig({ ...DATA, image: ' ' })).toEqual({
      config: null,
      problems: ['missing image'],
    });
  });

  it('wants an https issuer URL', () => {
    expect(parseTerminalConfig({ ...DATA, issuerURL: 'http://issuer.example.test' })).toEqual({
      config: null,
      problems: ['issuerURL is not an https URL'],
    });
  });
});

describe('terminalNamespace', () => {
  it('defaults to headlamp-terminals', () => {
    expect(terminalNamespace(undefined, 'main')).toBe('headlamp-terminals');
    expect(terminalNamespace({ namespaces: { main: ' ' } }, 'main')).toBe('headlamp-terminals');
  });

  it('uses the setting for the cluster', () => {
    const settings = { namespaces: { main: 'headlamp-term-alice' } };
    expect(terminalNamespace(settings, 'main')).toBe('headlamp-term-alice');
    expect(terminalNamespace(settings, 'other')).toBe('headlamp-terminals');
  });
});
