import express from "express"
import fs from "fs"
import path from "path"
import db from "../database.js"
import upload, { pastaEspecialidades } from "../config/multer.js"

const router = express.Router()

const CAMPOS = `id, nome, descricao, imagem, ativo, criado_em, atualizado_em`

// define a pasta de destino antes do multer processar o arquivo
const definirTipoEspecialidade = (req, res, next) => {
    req.tipoUpload = "especialidade"
    next()
}

// executa o multer e devolve 400 se o arquivo for inválido (formato ou tamanho)
const uploadImagem = (req, res, next) => {
    upload.single("imagem")(req, res, (err) => {
        if (err) {
            const erro = err.code === "LIMIT_FILE_SIZE"
                ? "A imagem deve ter no máximo 5MB"
                : err.message

            return res.status(400).json({ erro })
        }
        next()
    })
}

const converterAtivo = (ativo) => (ativo === "true" || ativo === true || ativo === "1" || ativo === 1 ? 1 : 0)

// apaga um arquivo de imagem do disco (ignora se não existir)
const apagarArquivo = (imagem) => {
    if (!imagem) return

    const caminho = path.join(pastaEspecialidades, path.basename(imagem))

    fs.unlink(caminho, (err) => {
        if (err && err.code !== "ENOENT") console.error(err)
    })
}

// LISTAR todas
router.get("/", async (req, res) => {
    try {
        const [especialidades] = await db.query(
            `select ${CAMPOS} from especialidades order by nome asc`
        )

        return res.json(especialidades)

    } catch (error) {
        console.error(error)

        return res.status(500).json({
            erro: "Erro ao listar as especialidades"
        })
    }
})

// BUSCAR uma por id
router.get("/:id", async (req, res) => {
    try {
        const { id } = req.params

        const [especialidades] = await db.query(
            `select ${CAMPOS} from especialidades where id = ?`,
            [id]
        )

        if (especialidades.length === 0) {
            return res.status(404).json({
                erro: "Especialidade não encontrada."
            })
        }

        return res.json(especialidades[0])

    } catch (error) {
        console.error(error)

        return res.status(500).json({
            erro: "Erro ao buscar a especialidade."
        })
    }
})

// CRIAR
router.post("/", definirTipoEspecialidade, uploadImagem, async (req, res) => {
    try {
        const nome = req.body.nome?.trim()
        const descricao = req.body.descricao?.trim() || null
        const ativo = req.body.ativo === undefined ? 1 : converterAtivo(req.body.ativo)

        if (!nome) {
            apagarArquivo(req.file?.filename)

            return res.status(400).json({
                erro: "O nome da especialidade é obrigatório"
            })
        }

        // imagem é opcional (a coluna aceita null)
        const imagem = req.file ? `/uploads/especialidades/${req.file.filename}` : null

        const [resultado] = await db.query(
            `insert into especialidades (nome, descricao, imagem, ativo)
             values (?, ?, ?, ?)`,
            [nome, descricao, imagem, ativo]
        )

        const [criada] = await db.query(
            `select ${CAMPOS} from especialidades where id = ?`,
            [resultado.insertId]
        )

        return res.status(201).json(criada[0])

    } catch (error) {
        console.error(error)

        // não deixa imagem órfã no disco se o insert falhou
        apagarArquivo(req.file?.filename)

        if (error.code === "ER_DUP_ENTRY") {
            return res.status(409).json({
                erro: "Já existe uma especialidade com esse nome"
            })
        }

        return res.status(500).json({
            erro: "Erro ao criar especialidade, por favor tente novamente!"
        })
    }
})

// EDITAR
router.put("/:id", definirTipoEspecialidade, uploadImagem, async (req, res) => {
    try {
        const { id } = req.params

        const nome = req.body.nome?.trim()
        const descricao = req.body.descricao?.trim() || null
        const ativo = req.body.ativo === undefined ? null : converterAtivo(req.body.ativo)

        if (!nome) {
            apagarArquivo(req.file?.filename)

            return res.status(400).json({
                erro: "O nome da especialidade é obrigatório"
            })
        }

        const [existente] = await db.query(
            `select imagem from especialidades where id = ?`,
            [id]
        )

        if (existente.length === 0) {
            apagarArquivo(req.file?.filename)

            return res.status(404).json({
                erro: "Especialidade não encontrada."
            })
        }

        let sql
        let parametros

        // só troca a imagem se o usuário enviou uma nova
        if (req.file) {
            const imagem = `/uploads/especialidades/${req.file.filename}`

            sql = `update especialidades
                   set nome = ?, descricao = ?, ativo = coalesce(?, ativo), imagem = ?
                   where id = ?`
            parametros = [nome, descricao, ativo, imagem, id]
        } else {
            sql = `update especialidades
                   set nome = ?, descricao = ?, ativo = coalesce(?, ativo)
                   where id = ?`
            parametros = [nome, descricao, ativo, id]
        }

        await db.query(sql, parametros)

        // remove a imagem antiga depois que o update deu certo
        if (req.file) {
            apagarArquivo(existente[0].imagem)
        }

        const [atualizada] = await db.query(
            `select ${CAMPOS} from especialidades where id = ?`,
            [id]
        )

        return res.json(atualizada[0])

    } catch (error) {
        console.error(error)

        apagarArquivo(req.file?.filename)

        if (error.code === "ER_DUP_ENTRY") {
            return res.status(409).json({
                erro: "Já existe uma especialidade com esse nome"
            })
        }

        return res.status(500).json({
            erro: "Erro ao atualizar especialidade."
        })
    }
})

// EXCLUIR
router.delete("/:id", async (req, res) => {
    try {
        const { id } = req.params

        const [existente] = await db.query(
            `select imagem from especialidades where id = ?`,
            [id]
        )

        if (existente.length === 0) {
            return res.status(404).json({
                erro: "Especialidade não encontrada."
            })
        }

        await db.query(`delete from especialidades where id = ?`, [id])

        apagarArquivo(existente[0].imagem)

        return res.status(200).json({
            mensagem: "Especialidade excluída com sucesso"
        })

    } catch (error) {
        console.error(error)

        // especialidade vinculada a médicos (chave estrangeira)
        if (error.code === "ER_ROW_IS_REFERENCED_2") {
            return res.status(409).json({
                erro: "Não é possível excluir: existem médicos vinculados a esta especialidade. Desative-a em vez disso."
            })
        }

        return res.status(500).json({
            erro: "Erro ao excluir a especialidade! Tente novamente."
        })
    }
})

export default router