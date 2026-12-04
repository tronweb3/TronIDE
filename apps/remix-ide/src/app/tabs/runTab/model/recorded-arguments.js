/* Copyright 2026 TronIDE. Licensed under the Apache License, Version 2.0. */

// A created{timestamp} marker is meaningful only in an ABI address slot.
// Text, bytes, tuple field names and quoted large integers must stay literal.
function mapAddress (value, parameter, convert) {
  if (!parameter) return value
  const array = /^(.*)\[[0-9]*\]$/.exec(parameter.type)
  if (array && Array.isArray(value)) return value.map(item => mapAddress(item, { ...parameter, type: array[1] }, convert))
  if (parameter.type === 'tuple' && value && typeof value === 'object') {
    const components = parameter.components || []
    if (Array.isArray(value)) return value.map((item, index) => mapAddress(item, components[index], convert))
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapAddress(item, components.find(component => component.name === key), convert)]))
  }
  return parameter.type === 'address' && typeof value === 'string' ? convert(value) : value
}

function mapRecordedAddresses (values, inputs = [], convert) {
  return values.map((value, index) => mapAddress(value, inputs[index], convert))
}

function canonicalParameterType (parameter) {
  return parameter.type.startsWith('tuple')
    ? '(' + (parameter.components || []).map(canonicalParameterType).join(',') + ')' + parameter.type.slice(5)
    : parameter.type.replace(/^(u?int)(?=\[|$)/, '$1256')
}

function recordedInterface (scenario, record, strict = false) {
  const abi = scenario.abis && scenario.abis[record.abi]
  if (!Array.isArray(abi)) return null
  const candidates = abi.filter(item => item.type === record.type && (record.type !== 'function' || item.name === record.name))
  const canonical = candidates.filter(item => '(' + (item.inputs || []).map(canonicalParameterType).join(',') + ')' === record.inputs)
  const legacy = candidates.filter(item => '(' + (item.inputs || []).map(input => input.type).join(',') + ')' === record.inputs)
  // Replay needs an exact, unique signature. Export's older metadata may
  // still infer the only ABI entry when a signature was not recorded.
  const exact = canonical.length === 1 ? canonical[0] : (!strict || !canonical.length) && legacy.length === 1 ? legacy[0] : null
  return exact || (!strict && candidates.length === 1 && candidates[0]) || null
}

function recordedInputs (scenario, record) {
  return recordedInterface(scenario, record)?.inputs || null
}

module.exports = { mapRecordedAddresses, recordedInputs, recordedInterface, canonicalParameterType }
