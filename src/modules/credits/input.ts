import {z} from "zod";
import {bookingInput} from "@/modules/bookings/input";

export const depositInput=bookingInput.extend({
  mode:z.literal("checkout").optional(),
  deposit:z.int().positive(),
  consent:z.literal("p3-local-v1"),
  code:z.string().trim().toUpperCase().regex(/^TB-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/).optional(),
});
