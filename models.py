from typing import Annotated
from pydantic import BaseModel, Field, ConfigDict

Numero = Annotated[str, Field(pattern=r'^[1-9]\d{6,14}$', description='Número internacional sin + ni espacios')]


class CommonSuccessModel(BaseModel):
    code: int
    id: str
    status: str
    ack: int = Field(description='0 error, 1 pendiente, 2 enviado, 3 entregado, 4 leído, 5 reproducido')
    estado: str
    from_user: str = Field(alias='from')
    to: str
    time: str
    session: str
    body: str = ''
    fromMe: bool
    model_config = ConfigDict(validate_by_name=True)


class EnviarMensajeModel(BaseModel):
    numero: Numero
    texto: str = Field(min_length=1, pattern=r'\S')
    session: str | None = Field(None, description='Sesión preferida; si se omite se balancea por carga')


class EnviarUbicacionModel(BaseModel):
    numero: Numero
    lat: float = Field(ge=-90, le=90, allow_inf_nan=False)
    lon: float = Field(ge=-180, le=180, allow_inf_nan=False)
    session: str | None = Field(None, description='Sesión preferida; si se omite se balancea por carga')
