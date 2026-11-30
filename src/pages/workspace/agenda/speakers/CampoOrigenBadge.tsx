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
  /** Si el campo tiene valor y no hay evidencia. */
  sinHistorial?: boolean
}

export function CampoOrigenBadge({ origen, sinHistorial }: Props) {
  if (origen) {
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
  if (sinHistorial) {
    return (
      <span className="ml-1.5 text-[10px] text-muted-foreground">
        Sin historial
      </span>
    )
  }
  return null
}
