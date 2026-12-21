import { z } from "zod";
import { linkKinds } from "./public/links.js";
const id = z.int().nonnegative();
export const edge = z.strictObject({
  v: z.literal(1),
  kind: z.enum(Object.keys(linkKinds)),
  target: id,
});
export const list = z.strictObject({ task: id });
export const edit = z.strictObject({
  task: id,
  action: z.enum(["add", "remove"]),
  link: edge,
  version: id,
  revision: id,
  mutation: z.uuid(),
});
export const assign = edit.omit({ action: true, link: true }).extend({
  patch: z
    .strictObject({
      owner: z.uuid().nullable().optional(),
      reviewer: z.uuid().nullable().optional(),
      watchers: z.array(z.uuid()).optional(),
    })
    .refine((value) => Object.keys(value).length > 0),
});
export const taskEdit = edit.omit({ action: true, link: true }).extend({
  patch: z
    .strictObject({
      title: z.string().trim().min(1).max(500).optional(),
      desc: z.string().max(16000).optional(),
      date: z.union([z.literal(""), z.iso.date()]).optional(),
    })
    .refine((value) => Object.keys(value).length > 0),
});
