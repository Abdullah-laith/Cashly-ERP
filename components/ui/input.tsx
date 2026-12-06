import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"
import { cn } from "cn"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        "h-10 w-full min-w-0 rounded-xl border border-[#3F3F46] bg-[#18181B] px-3 py-1 text-base text-slate-100 transition-all duration-200 outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-slate-400 focus-visible:border-orange-500 focus-visible:ring-2 focus-visible:ring-orange-500/20 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-[#141417] disabled:opacity-50 aria-invalid:border-rose-500 aria-invalid:ring-2 aria-invalid:ring-rose-500/20 md:text-sm dark:border-[#3F3F46] dark:bg-[#18181B] dark:text-[#F8FAFC] dark:placeholder:text-[#94A3B8] dark:disabled:bg-[#141417]",
        className
      )}
      {...props}
    />
  )
}

export { Input }
