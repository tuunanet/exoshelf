import { describe, expect, it } from "vite-plus/test";

import { validateOperationDocument } from "../../../tests/support/hardcover/graphqlContract";
import { OPERATION_DOCUMENTS } from "../../../tests/support/hardcover/operationDocuments";
import { HARDCOVER_SCHEMA_CONTRACT } from "../../../tests/support/hardcover/schemaContract";

describe("Hardcover schema contract", () => {
  it.each(OPERATION_DOCUMENTS)(
    "validates %s against the public schema snapshot",
    (_name, document) => {
      expect(() => validateOperationDocument(document, HARDCOVER_SCHEMA_CONTRACT)).not.toThrow();
    },
  );

  it("rejects a field outside the snapshot", () => {
    expect(() =>
      validateOperationDocument("query Bad { books { id notAField } }", HARDCOVER_SCHEMA_CONTRACT),
    ).toThrow(/unknown field query\.books\.notAField/);
  });
});
