/** Перевірка вхідних даних, спільна для кількох адрес API */
import { z } from "zod";
import { uuid } from "./http";

export const quickBody = z.object({ title: z.string().trim().min(1).max(80), text: z.string().trim().min(1).max(2000), directionId: uuid.nullable(), shared: z.boolean() });
