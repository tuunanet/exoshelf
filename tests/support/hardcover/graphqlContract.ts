import type { ContractField, HardcoverSchemaContract } from "./schemaContract";

interface Token {
  kind: "name" | "string" | "punct";
  value: string;
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index]!;
    if (/\s|,/.test(char)) {
      index += 1;
      continue;
    }
    if (char === "#") {
      while (index < source.length && source[index] !== "\n") index += 1;
      continue;
    }
    if (char === '"') {
      let end = index + 1;
      while (end < source.length) {
        if (source[end] === "\\") {
          end += 2;
          continue;
        }
        if (source[end] === '"') {
          end += 1;
          break;
        }
        end += 1;
      }
      tokens.push({ kind: "string", value: source.slice(index, end) });
      index = end;
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      let end = index + 1;
      while (end < source.length && /[A-Za-z0-9_]/.test(source[end]!)) end += 1;
      tokens.push({ kind: "name", value: source.slice(index, end) });
      index = end;
      continue;
    }
    tokens.push({ kind: "punct", value: char });
    index += 1;
  }
  return tokens;
}

class ContractParser {
  private index = 0;

  constructor(
    private readonly tokens: Token[],
    private readonly schema: HardcoverSchemaContract,
  ) {}

  parseDocument(): void {
    const operation = this.peek();
    if (
      operation?.kind !== "name" ||
      (operation.value !== "query" && operation.value !== "mutation")
    ) {
      throw new Error(`expected query or mutation, got ${operation?.value ?? "end of input"}`);
    }
    this.index += 1;
    if (this.peek()?.kind === "name") this.index += 1;
    this.skipBalanced("(", ")");
    if (this.peek()?.value !== "{")
      throw new Error("expected selection set after operation header");
    const root = operation.value === "query" ? this.schema.query : this.schema.mutation;
    this.parseSelection(root, operation.value);
    if (this.index < this.tokens.length) {
      throw new Error(`unexpected trailing token ${this.peek()?.value ?? ""}`);
    }
  }

  private parseSelection(fields: Record<string, ContractField>, path: string): void {
    this.expect("{");
    while (this.peek()?.value !== "}") {
      const fieldToken = this.peek();
      if (fieldToken === undefined) throw new Error(`unterminated selection at ${path}`);
      if (fieldToken.kind !== "name") throw new Error(`expected field name at ${path}`);
      this.index += 1;
      let fieldName = fieldToken.value;
      if (this.peek()?.value === ":") {
        this.index += 1;
        const aliased = this.peek();
        if (aliased?.kind !== "name") {
          throw new Error(`expected field name after alias at ${path}`);
        }
        this.index += 1;
        fieldName = aliased.value;
      }
      const args = this.peek()?.value === "(" ? this.parseArgumentNames() : [];
      if (this.peek()?.value === "@") {
        this.index += 1;
        if (this.peek()?.kind === "name") this.index += 1;
        this.skipBalanced("(", ")");
      }
      const definition = fields[fieldName];
      if (definition === undefined) throw new Error(`unknown field ${path}.${fieldName}`);
      for (const arg of args) {
        if (!(definition.args ?? []).includes(arg)) {
          throw new Error(`unknown argument ${arg} on ${path}.${fieldName}`);
        }
      }
      if (this.peek()?.value === "{") {
        if (definition.type === undefined) {
          throw new Error(`scalar field ${path}.${fieldName} cannot have a selection set`);
        }
        const typeDefinition = this.schema.types[definition.type];
        if (typeDefinition === undefined) {
          throw new Error(`schema snapshot has no type ${definition.type}`);
        }
        this.parseSelection(typeDefinition.fields, `${path}.${fieldName}`);
      } else if (definition.type !== undefined) {
        throw new Error(`object field ${path}.${fieldName} requires a selection set`);
      }
    }
    this.expect("}");
  }

  private parseArgumentNames(): string[] {
    this.expect("(");
    const names: string[] = [];
    let parentheses = 1;
    let braces = 0;
    let brackets = 0;
    while (this.index < this.tokens.length) {
      const token = this.tokens[this.index]!;
      if (token.kind === "punct") {
        if (token.value === "(") parentheses += 1;
        if (token.value === ")") parentheses -= 1;
        if (token.value === "{") braces += 1;
        if (token.value === "}") braces -= 1;
        if (token.value === "[") brackets += 1;
        if (token.value === "]") brackets -= 1;
        this.index += 1;
        if (parentheses === 0 && braces === 0 && brackets === 0) return names;
        continue;
      }
      if (
        parentheses === 1 &&
        braces === 0 &&
        brackets === 0 &&
        token.kind === "name" &&
        this.tokens[this.index + 1]?.value === ":"
      ) {
        names.push(token.value);
      }
      this.index += 1;
    }
    throw new Error("unterminated argument list");
  }

  private skipBalanced(open: string, close: string): void {
    if (this.peek()?.value !== open) return;
    let depth = 0;
    while (this.index < this.tokens.length) {
      const token = this.tokens[this.index]!;
      this.index += 1;
      if (token.value === open) depth += 1;
      else if (token.value === close) {
        depth -= 1;
        if (depth === 0) return;
      }
    }
    throw new Error(`unterminated ${open}`);
  }

  private peek(): Token | undefined {
    return this.tokens[this.index];
  }

  private expect(value: string): void {
    const token = this.peek();
    if (token?.value !== value) {
      throw new Error(`expected ${value}, got ${token?.value ?? "end of input"}`);
    }
    this.index += 1;
  }
}

export function validateOperationDocument(document: string, schema: HardcoverSchemaContract): void {
  new ContractParser(tokenize(document), schema).parseDocument();
}
