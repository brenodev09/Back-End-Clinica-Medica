
const express = require("express")
const cors = require("cors")
require('dotenv').config()

const pool = require("./database")
const app = express()

app.use(cors())
app.use(express.json())


app.get('/', (req,res) =>{
    res.json({
        mensagem:"API do aplicativo de Clínica Médica está funcionando corretamente!"
    })
})

app.get("/testeConexao", async(req,res) =>{
    try{
        const [resultado] = await pool.query("SELECT 1 AS teste")

        res.json({
            mensaem:"Banco de dados está conectado corretamente",
            resultado
        })
    } catch(error){
        console.error(error)
        res.status(500).json({
            erro:"Erro ao se conectar com o banco de dados"
        })
    }
})


app.listen(3000, () => {
    console.log("Servidor rodando na porta 3000")
})