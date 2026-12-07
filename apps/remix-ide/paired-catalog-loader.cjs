'use strict'

const fs = require('fs')
const path = require('path')

// The workbench loads both languages synchronously. Interleave translations
// and emit each English key once, without dropping messages or deferring them
// behind a network request. Authoring and non-webpack consumers keep JSON.
module.exports = function pairedCatalogLoader () {
  const options = this.getOptions ? this.getOptions() : {}
  const locales = ['zh-CN', 'zh-TW']
  const catalogs = locales.map(locale => {
    const file = path.join(path.dirname(this.resourcePath), options.catalogDirectory || 'locales', locale + '.json')
    this.addDependency(file)
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  })
  const keys = new Set(catalogs.flatMap(catalog => Object.keys(catalog)))
  const rows = [...keys].map(key => [key, ...catalogs.map(catalog => Object.hasOwn(catalog, key) ? catalog[key] : null)])
  const expression = `Object.fromEntries(${JSON.stringify(locales)}.map((locale,index)=>[locale,Object.fromEntries(rows.filter(row=>row[index+1]!==null).map(row=>[row[0],row[index+1]]))]))`
  const output = options.registerRuntime ? `require(${JSON.stringify(options.registerRuntime)}).registerMessages(${expression})` : `module.exports=${expression}`
  return `'use strict';const rows=${JSON.stringify(rows)};${output};`
}
