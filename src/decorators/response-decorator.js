const logger = require('../logger')
const constants = require('../helpers/constants')
const { isTest } = require('../helpers/app-helper')
const {
  ServiceUnavailableError
} = require('../helpers/errors')

function buildStructuredErrorBody (errorObj) {
  if (typeof errorObj.toResponseBody === 'function') {
    return errorObj.toResponseBody()
  }
  return null
}

function handleErrors (f, successCode, errorsCodes) {
  return async function (...args) {
    if (isTest()) {
      return f.apply(this, args)
    }

    let responseObject = {}
    try {
      const responseBody = await f.apply(this, args)
      responseObject = { code: successCode, body: responseBody }
    } catch (err) {
      logger.error('error: ' + err)

      // checking is err just string or Error object and wrapping it by new obj
      let errorObj = {}
      if (!err.message) {
        errorObj.message = err
      } else {
        errorObj = err
      }

      const structuredBody = buildStructuredErrorBody(errorObj)
      if (structuredBody) {
        const code = errorObj instanceof ServiceUnavailableError
          ? constants.HTTP_CODE_SERVICE_UNAVAILABLE
          : constants.HTTP_CODE_UNAUTHORIZED
        responseObject = { code, body: structuredBody }
        return responseObject
      }

      let code
      if (errorsCodes) {
        errorsCodes.some((errCodeDescr) => {
          const isCurrentCode = errCodeDescr.errors.some((err) => {
            return errorObj instanceof err
          })
          if (isCurrentCode) {
            code = errCodeDescr.code
            return true
          }
          return false
        })
      }
      if (!code) {
        code = constants.HTTP_CODE_INTERNAL_ERROR
        logger.error({ msg: 'Unexpected error', stack: errorObj.stack })
      }

      responseObject = {
        code,
        body: {
          name: errorObj.name,
          message: errorObj.message
        }
      }
    }

    return responseObject
  }
}

module.exports = {
  handleErrors
}
