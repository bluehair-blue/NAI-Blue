import { describe, expect, it } from 'vitest'
import { typeFixtureEntityId } from '../../helpers/composition-types.typecheck'

describe('Composition v2 compile-time type fixtures', () => {
    it('retains valid fixture constants', () => {
        expect(typeFixtureEntityId).toBe('entity:type-fixture')
    })
})
