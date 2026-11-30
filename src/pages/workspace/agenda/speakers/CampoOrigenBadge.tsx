import { Badge } from '@/components/ui/badge'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import {
  textoTooltipProcedencia,
  type OrigenCampoResult,
} from '@/lib/procedencia'

type Props = {
  origen: OrigenCampoResult | null
}

/** Badge de origen solo cuando hay evidencia; sin evidencia → null. */
export function CampoOrigenBadge({ origen }: Props) {
  if (!origen) return null

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge
            variant="secondary"
            className="ml-1.5 max-w-[12rem] truncate align-middle text-[10px] font-normal"
          >
            {origen.etiqueta}
          </Badge>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs text-xs">
          {textoTooltipProcedencia(origen)}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
