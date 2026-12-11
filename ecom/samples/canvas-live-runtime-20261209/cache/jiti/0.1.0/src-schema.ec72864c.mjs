"use strict";Object.defineProperty(exports, "__esModule", { value: true });exports.string = exports.optional = exports.object = exports.enumeration = exports.boolean = exports.array = void 0; // Same TypeBox Kind tagging as AGH examples/packages/hot-tool-plugin; no runtime dependency.
const Kind = Symbol.for('TypeBox.Kind'),
  Optional = Symbol.for('TypeBox.Optional');
const string = (maxLength = 4096, minLength = 1) => ({
  [Kind]: 'String',
  type: 'string',
  minLength,
  maxLength
});exports.string = string;
const boolean = () => ({ [Kind]: 'Boolean', type: 'boolean' });exports.boolean = boolean;
const enumeration = (...values) => ({
  [Kind]: 'Union',
  anyOf: values.map((value) => ({ [Kind]: 'Literal', const: value, type: 'string' }))
});exports.enumeration = enumeration;
const optional = (schema) => ({ ...schema, [Optional]: 'Optional' });exports.optional = optional;
const object = (properties) => ({
  [Kind]: 'Object',
  type: 'object',
  properties,
  required: Object.keys(properties).filter((key) => !properties[key][Optional]),
  additionalProperties: false
});exports.object = object;
const array = (items, maxItems) => ({ [Kind]: 'Array', type: 'array', items, minItems: 0, maxItems });exports.array = array; /* v9-fb27367eb17d1e5b */
