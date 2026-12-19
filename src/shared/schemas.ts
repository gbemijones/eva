import { z } from 'zod'

export const MAX_TEXT_INPUT = 4000

/** Text typed into the panel. Validated in main before anything uses it. */
export const SubmitTextArg = z.string().trim().min(1).max(MAX_TEXT_INPUT)

export const ListMemoriesArg = z.string().max(200)
export const UpdateMemoryArg = z
  .object({ id: z.number().int().positive(), content: z.string().trim().min(1).max(2000), category: z.string().trim().max(40).nullable() })
  .strict()
export const DeleteMemoryArg = z.number().int().positive()

/** Click on Approve or Cancel in the approval card. */
export const ApprovalAnswerArg = z.object({ id: z.string().uuid(), approved: z.boolean() }).strict()
