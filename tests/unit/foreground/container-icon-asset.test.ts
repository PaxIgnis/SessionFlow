import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const repositoryRoot = path.resolve(
  fileURLToPath(new URL('../../..', import.meta.url)),
)

describe('Firefox container icon asset', () => {
  it('matches the pinned container icon sprite', async () => {
    const source = await fs.readFile(
      path.resolve(repositoryRoot, 'public/icons/usercontext.svg'),
      'utf8',
    )

    // The sprite is Mozilla's usercontext.svg (MPL-2.0) with only the fill
    // color adapted, plus the robot icon from Mozilla's separate robot.svg,
    // wrapped in <g transform="scale(2)"> to fit the sprite's 32px grid.
    // Update this hash only for deliberate changes to the artwork.
    expect(createHash('sha256').update(source).digest('hex')).toBe(
      '9fab0c7f4cac7236225f899bd5d2be5eaa792924dc7cc08967e2abfc03ae3131',
    )
  })
})
