// 按 DSH 支持的受限 JSON Schema 子集，离线自检所有工具定义的 parameters / output.schema
import { TOOL_DEFS } from '../index.js';

const CONSTRAINT = new Set(['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const']);
const ANNOTATION = new Set(['description', 'title', 'default', 'examples']);
const SCALARS = new Set(['string', 'number', 'integer', 'boolean', 'null', 'object', 'array']);

const problems = [];

function check(schema, where) {
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) {
    problems.push(`${where}: schema 不是对象`);
    return;
  }
  for (const key of Object.keys(schema)) {
    if (!CONSTRAINT.has(key) && !ANNOTATION.has(key)) {
      problems.push(`${where}.${key}: 关键字不在允许集合内`);
    }
  }
  if ('type' in schema) {
    if (Array.isArray(schema.type)) problems.push(`${where}.type: 不接受数组形式`);
    else if (!SCALARS.has(schema.type)) problems.push(`${where}.type: 未知类型 ${schema.type}`);
  }
  if ('additionalProperties' in schema && typeof schema.additionalProperties !== 'boolean') {
    problems.push(`${where}.additionalProperties: 必须是 boolean`);
  }
  if ('required' in schema) {
    if (!Array.isArray(schema.required) || schema.required.some((r) => typeof r !== 'string')) {
      problems.push(`${where}.required: 必须是字符串数组`);
    }
  }
  if ('properties' in schema) {
    if (typeof schema.properties !== 'object' || schema.properties === null) {
      problems.push(`${where}.properties: 必须是对象`);
    } else {
      for (const [k, v] of Object.entries(schema.properties)) check(v, `${where}.properties.${k}`);
    }
  }
  if ('items' in schema) check(schema.items, `${where}.items`);
  if ('oneOf' in schema) {
    if (!Array.isArray(schema.oneOf)) problems.push(`${where}.oneOf: 必须是数组`);
    else schema.oneOf.forEach((s, i) => check(s, `${where}.oneOf[${i}]`));
  }
}

for (const tool of TOOL_DEFS) {
  check(tool.parameters, `${tool.name}.parameters`);
  if (tool.output && tool.output.schema) check(tool.output.schema, `${tool.name}.output.schema`);
  // presentCall / render 只要求是函数
  if (tool.presentCall && typeof tool.presentCall !== 'function') {
    problems.push(`${tool.name}.presentCall: 不是函数`);
  }
  if (tool.output && typeof tool.output.render !== 'function') {
    problems.push(`${tool.name}.output.render: 不是函数`);
  }
}

console.log(`检查了 ${TOOL_DEFS.length} 个工具`);
if (problems.length === 0) {
  console.log('✅ 全部符合 DSH 受限 schema 子集');
} else {
  console.log(`❌ 发现 ${problems.length} 处问题：`);
  for (const p of problems) console.log('  - ' + p);
  process.exitCode = 1;
}
