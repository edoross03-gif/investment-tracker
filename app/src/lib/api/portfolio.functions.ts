import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import {
  addStatement,
  loadDashboard,
  removeStatement,
  setManualPrice,
  setSpentOutside,
  setTradedOutside,
} from "../portfolio.server";

export const getDashboard = createServerFn({ method: "POST" })
  .inputValidator(z.object({ force: z.boolean() }))
  .handler(({ data }) => loadDashboard(data.force));

export const uploadStatement = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({ fileName: z.string().min(1), rows: z.array(z.record(z.string())).max(100_000) }),
  )
  .handler(({ data }) => addStatement(data.fileName, data.rows));

export const deleteStatement = createServerFn({ method: "POST" })
  .inputValidator(z.object({ id: z.string() }))
  .handler(({ data }) => removeStatement(data.id));

export const savePrice = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({ type: z.string(), ticker: z.string(), eur: z.number().positive().nullable() }),
  )
  .handler(({ data }) => setManualPrice(data.type, data.ticker, data.eur));

export const saveTradedOutside = createServerFn({ method: "POST" })
  .inputValidator(z.object({ ticker: z.string().min(1), traded: z.boolean() }))
  .handler(({ data }) => setTradedOutside(data.ticker, data.traded));

export const saveSpentOutside = createServerFn({ method: "POST" })
  .inputValidator(z.object({ ticker: z.string().min(1), spent: z.boolean() }))
  .handler(({ data }) => setSpentOutside(data.ticker, data.spent));
