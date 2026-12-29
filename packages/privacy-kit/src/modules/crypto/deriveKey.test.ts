import { describe, expect, test } from 'vitest';
import { deriveSecretKeyTreeChild } from './deriveKey';
import { decodeHex, encodeHex } from '../formats/hex';

describe('deriveSecretKeyTreeChild', () => {
    test('derives the recorded key and chain code at every step of a path', () => {
        const rootChainCode = decodeHex('81ECFD529E8EF95DD5C06CFE169158CF02B7C09A33746C527B4BD4D740B9CC5A');

        const child = deriveSecretKeyTreeChild(rootChainCode, 'child1');
        expect(encodeHex(child.key)).toEqual('D5EAE039FB9143E9433BB1ADC104C2FF5D7FA6751E680B4B1CBC7ADF1AF65BF3');
        expect(encodeHex(child.chainCode)).toEqual('8AA339189BAB38B51DD8770B1498682BCB03E42240E273041ACC7E3DF62FE868');

        const grandchild = deriveSecretKeyTreeChild(child.chainCode, 'child2');
        expect(encodeHex(grandchild.key)).toEqual('1011C097D2105D27362B987A631496BBF68B836124D1D072E9D1613C6028CF75');
        expect(encodeHex(grandchild.chainCode)).toEqual('BE98EF894B1C62B8253B480DD415B6EB707028362F2FCECF2CB3871DB8B007F1');
    });

    test('gives another key for another index', () => {
        const chainCode = decodeHex('81ECFD529E8EF95DD5C06CFE169158CF02B7C09A33746C527B4BD4D740B9CC5A');

        expect(encodeHex(deriveSecretKeyTreeChild(chainCode, 'child1').key))
            .not.toEqual(encodeHex(deriveSecretKeyTreeChild(chainCode, 'child2').key));
    });
});
