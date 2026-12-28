// Wraps every :hover selector in @media (hover: hover) so touch taps never
// latch a hover state. Mixed selector lists are split so :focus-within keeps
// working on touch. Idempotent: rules already in a hover media query are left
// alone. Run after adding hover rules: node scripts/guard-hover.mjs
import postcss from 'postcss'
import { readFileSync, writeFileSync } from 'node:fs'

const files = ['src/styles/base.css', 'src/styles/app.css']
const plugin = {
  postcssPlugin: 'lumiverse-hover-guard',
  Once(root) {
    const rules = []
    root.walkRules((rule) => {
      if (!rule.selector || !rule.selector.includes(':hover')) return
      let parent = rule.parent
      while (parent) {
        if (parent.type === 'atrule' && parent.name === 'media' && /hover\s*:\s*(hover|none)/.test(parent.params)) return
        parent = parent.parent
      }
      rules.push(rule)
    })
    for (const rule of rules) {
      if (!rule.parent) continue
      const hover = rule.selectors.filter((s) => s.includes(':hover'))
      const other = rule.selectors.filter((s) => !s.includes(':hover'))
      if (hover.length === 0) continue
      if (other.length > 0) {
        rule.parent.insertBefore(rule, rule.clone({ selector: other.join(', ') }))
        rule.selector = hover.join(', ')
      }
      const media = postcss.atRule({ name: 'media', params: '(hover: hover)' })
      rule.replaceWith(media)
      media.append(rule)
    }
  },
}

for (const file of files) {
  const src = readFileSync(file, 'utf8')
  const result = await postcss([plugin]).process(src, { from: file })
  if (result.css !== src) {
    writeFileSync(file, result.css)
    console.log('guarded', file)
  } else {
    console.log('unchanged', file)
  }
}
