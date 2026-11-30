import express from "express"
import cors from "cors"

import pool from "./database.js"
import UsuariosRoutes from "./routes/usuarios.routes.js"
import EspecialidadesRoutes from "./routes/especialidades.routes.js"
import MedicosRoutes from "./routes/medicos.routes.js"
import DiponibilidadesMedicoRoutes from "./routes/disponibilidadesMedicos.routes.js"
import BloqueiosAgendaRoutes from "./routes/bloqueiosAgenda.routes.js"
import AgendamentosRoutes from "./routes/agendamentos.routes.js"
import SolicitacoesAgendamentoRoutes from "./routes/solicitacoesAgendamento.routes.js"
import DashboardRoutes from "./routes/dashboard.routes.js"

import { pastaUsuarios, pastaMedicos, pastaEspecialidades } from "./config/multer.js"



const app = express()

app.use(cors())
app.use(express.json())
app.use("/uploads/usuarios", express.static(pastaUsuarios))
app.use("/uploads/medicos", express.static(pastaMedicos))
app.use("/uploads/especialidades", express.static(pastaEspecialidades))


app.get("/", (req, res) => {
    res.json({
        mensagem: "API do aplicativo de Clínica Médica está funcionando corretamente!"
    })
})

app.get("/testeConexao", async (req, res) => {
    try {
        const [resultado] = await pool.query("SELECT 1 AS teste")

        res.json({
            mensagem: "Banco de dados está conectado corretamente",
            resultado
        })
    } catch (error) {
        console.error(error)
        res.status(500).json({
            erro: "Erro ao se conectar com o banco de dados"
        })
    }
})

// Rotas de usuários (cadastro, listagem, busca por id)
app.use("/usuarios", UsuariosRoutes)
app.use("/especialidades", EspecialidadesRoutes)
app.use("/medicos", MedicosRoutes)
app.use("/disponibilidadesMedicos", DiponibilidadesMedicoRoutes)
app.use("/bloqueiosAgendaMedico", BloqueiosAgendaRoutes)
app.use("/agendamentos", AgendamentosRoutes)
app.use("/solicitacoes-agendamento", SolicitacoesAgendamentoRoutes)
app.use("/dashboard", DashboardRoutes)


app.listen(3000, () => {
    console.log("Servidor rodando na porta 3000")
})
